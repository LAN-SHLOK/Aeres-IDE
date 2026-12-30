"""Debugger bridge: passes Debug Adapter Protocol messages between the IDE and debugpy."""

import asyncio
import json
import os
import shutil
import socket
import subprocess
import threading

from fastapi import APIRouter, WebSocket, WebSocketDisconnect

from app.core.access import accept_websocket

router = APIRouter()

CONNECT_TIMEOUT = 15  # seconds; Python can start slowly on the first run


def _free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class DAPProxy:
    def __init__(self, websocket: WebSocket):
        self.ws = websocket
        self.loop = asyncio.get_running_loop()
        self.proc = None
        self.reader = None
        self.writer = None
        self.read_task = None

    async def _send(self, message: dict):
        try:
            await self.ws.send_text(json.dumps(message))
        except Exception:
            pass  # the IDE closed the connection

    async def _output(self, text: str, category: str = "stderr"):
        await self._send({"type": "event", "event": "output", "body": {"output": text, "category": category}})

    async def _fail(self, text: str):
        await self._output(text)
        await self.close()
        await self._send({"type": "event", "event": "terminated"})

    async def launch(self, file_path: str):
        if self.proc:
            return
        if not file_path.lower().endswith(".py") or not os.path.isfile(file_path):
            await self._fail("Debugging works for Python files. Use Run for other languages.\n")
            return

        port = _free_port()
        # A list of arguments, never a shell string: a file name must not be able to run commands
        # Look it up on PATH: Windows would otherwise prefer a python.exe next to this program
        cmd = [shutil.which("python") or "python", "-u", "-Xfrozen_modules=off", "-m", "debugpy",
               "--listen", f"127.0.0.1:{port}", "--wait-for-client", file_path]
        try:
            self.proc = subprocess.Popen(
                cmd, cwd=os.path.dirname(file_path) or None,
                stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
            )
        except OSError as e:
            await self._fail(f"Could not start Python: {e}\n")
            return
        for stream, category in ((self.proc.stdout, "stdout"), (self.proc.stderr, "stderr")):
            threading.Thread(target=self._forward_output, args=(stream, category), daemon=True).start()

        deadline = self.loop.time() + CONNECT_TIMEOUT
        while True:
            try:
                self.reader, self.writer = await asyncio.open_connection("127.0.0.1", port)
                break
            except OSError:
                if self.proc.poll() is not None or self.loop.time() > deadline:
                    await self._fail("The debugger did not start. If debugpy is missing, run: pip install debugpy\n")
                    return
                await asyncio.sleep(0.2)
        self.read_task = asyncio.create_task(self._read_loop())
        await self._send({"type": "event", "event": "dap_connected"})

    def _forward_output(self, stream, category: str):
        for line in iter(stream.readline, b""):
            asyncio.run_coroutine_threadsafe(
                self._output(line.decode("utf-8", errors="replace"), category), self.loop)

    async def _read_loop(self):
        try:
            while True:
                header = await self.reader.readuntil(b"\r\n\r\n")
                length = int(header.decode("ascii").lower().split("content-length:")[1].split("\r\n")[0])
                message = json.loads(await self.reader.readexactly(length))
                # debugpy repeats the program's output, which already arrives from the process
                if message.get("event") == "output" and message.get("body", {}).get("category") in ("stdout", "stderr"):
                    continue
                await self._send(message)
        except (asyncio.IncompleteReadError, ConnectionError, OSError, ValueError, IndexError):
            await self._send({"type": "event", "event": "terminated"})

    async def send_to_dap(self, text: str):
        if not self.writer:
            return
        body = text.encode("utf-8")
        self.writer.write(f"Content-Length: {len(body)}\r\n\r\n".encode("ascii") + body)
        try:
            await self.writer.drain()
        except ConnectionError:
            pass

    async def close(self):
        if self.read_task:
            self.read_task.cancel()
        if self.writer:
            self.writer.close()
        if self.proc and self.proc.poll() is None:
            self.proc.kill()


@router.websocket("/ws")
async def dap_websocket_endpoint(websocket: WebSocket):
    if not await accept_websocket(websocket):
        return
    proxy = DAPProxy(websocket)
    try:
        while True:
            data = await websocket.receive_text()
            msg = json.loads(data)
            if msg.get("command") == "launch" and "file_path" in msg:
                await proxy.launch(str(msg["file_path"]))
            else:
                await proxy.send_to_dap(data)
    except WebSocketDisconnect:
        pass
    except Exception as e:
        print(f"DAP WS Error: {e}")
    finally:
        await proxy.close()
