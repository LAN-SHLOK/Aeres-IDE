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


def choose_python(chosen: str) -> str:
    """The Python of the environment picked in the status bar, else the one on PATH.
    Only a real Python program is accepted, never any file the request names."""
    if chosen and os.path.isfile(chosen) and os.path.basename(chosen).lower().startswith("python"):
        return chosen
    # Look it up on PATH: Windows would otherwise prefer a python.exe next to this program
    return shutil.which("python") or "python"


def program_env() -> dict:
    """The program writes UTF-8: through a pipe Windows Python would use the old code page
    and crash on the first character outside it (print("héllo ✓"))."""
    return {**os.environ, "PYTHONIOENCODING": "utf-8", "PYTHONUTF8": "1"}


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

    async def launch(self, file_path: str, python: str = ""):
        if self.proc:
            return
        if not file_path.lower().endswith(".py") or not os.path.isfile(file_path):
            await self._fail("Debugging works for Python files. Use Run for other languages.\n")
            return

        port = _free_port()
        # A list of arguments, never a shell string: a file name must not be able to run commands
        cmd = [choose_python(python), "-u", "-Xfrozen_modules=off", "-m", "debugpy",
               "--listen", f"127.0.0.1:{port}", "--wait-for-client", file_path]
        try:
            self.proc = subprocess.Popen(
                cmd, cwd=os.path.dirname(file_path) or None,
                # A pipe, not nothing: input() reads what the user types in the Debug panel
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                env=program_env(),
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
                    await self._fail(f"The debugger did not start. If debugpy is missing, run: \"{cmd[0]}\" -m pip install debugpy\n")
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

    def send_input(self, text: str):
        """A line typed by the user, for the program's input()."""
        if not self.proc or self.proc.poll() is not None or not self.proc.stdin:
            return
        try:
            self.proc.stdin.write(text.encode("utf-8") + b"\n")
            self.proc.stdin.flush()
        except OSError:
            pass  # the program has ended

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
                await proxy.launch(str(msg["file_path"]), str(msg.get("python") or ""))
            elif msg.get("command") == "stdin":
                proxy.send_input(str(msg.get("text", "")))
            else:
                await proxy.send_to_dap(data)
    except WebSocketDisconnect:
        pass
    except Exception as e:
        print(f"DAP WS Error: {e}")
    finally:
        await proxy.close()
