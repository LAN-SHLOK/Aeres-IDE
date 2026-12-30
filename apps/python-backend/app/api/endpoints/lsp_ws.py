from fastapi import APIRouter, WebSocket, WebSocketDisconnect
import json
import asyncio
import os
import subprocess
import sys
from pathlib import Path

try:
    import jedi
    JEDI_AVAILABLE = True
except ImportError:
    JEDI_AVAILABLE = False

from app.core.access import accept_websocket

router = APIRouter()

def typescript_server():
    """The JS/TS language server that comes with the app: (command, start options).

    It needs Node.js, but no internet. TypeScript is always our own copy: the one inside
    the opened project is that project's code and must not run just because a file is open.
    """
    if getattr(sys, "frozen", False):
        packages = Path(sys.executable).parent / "lsp"
    else:
        packages = Path(__file__).resolve().parents[5] / "node_modules"
    server = packages / "typescript-language-server" / "lib" / "cli.mjs"
    if not server.is_file():
        return None, None
    options = {"tsserver": {"path": str(packages / "typescript" / "lib" / "tsserver.js")},
               "disableAutomaticTypingAcquisition": True}
    return f'node "{server}" --stdio', options


class LSPClient:
    def __init__(self, cmd: str, options: dict | None = None):
        self.cmd = cmd
        self.options = options
        self.proc = None
        self.req_id = 1
        self.pending = {}
        self.versions = {}  # file uri -> version last sent
        self.initialized = False
        
    async def start(self):
        if self.proc is not None:
            return
        
        import threading
        self.proc = subprocess.Popen(
            self.cmd,
            shell=True,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            creationflags=subprocess.CREATE_NO_WINDOW if os.name == 'nt' else 0
        )
        
        threading.Thread(target=self._read_thread, daemon=True).start()
        
        await self.send_request("initialize", {
            "processId": os.getpid(),
            "rootUri": None,
            "capabilities": {},
            "initializationOptions": self.options or {}
        })
        await self.send_notification("initialized", {})
        self.initialized = True
        
    def _read_thread(self):
        self._read_messages()
        # The server stopped (or is not installed): do not leave anyone waiting
        if lsp_clients.get(self.cmd) is self:
            lsp_clients.pop(self.cmd)
        for fut, loop in list(self.pending.values()):
            loop.call_soon_threadsafe(lambda f=fut: f.done() or f.set_exception(ConnectionError("language server stopped")))
        self.pending.clear()

    def _read_messages(self):
        while True:
            try:
                headers = {}
                while True:
                    line = self.proc.stdout.readline().decode('utf-8')
                    if not line or line == '\r\n':
                        break
                    key, value = line.split(':', 1)
                    headers[key.strip()] = value.strip()
                
                if "Content-Length" not in headers:
                    break
                
                content_length = int(headers["Content-Length"])
                body = self.proc.stdout.read(content_length)
                msg = json.loads(body.decode('utf-8'))
                
                if "id" in msg and msg["id"] in self.pending:
                    fut, loop = self.pending.pop(msg["id"])
                    loop.call_soon_threadsafe(lambda f=fut, m=msg: f.done() or f.set_result(m))
            except Exception:
                break
                
    async def send_request(self, method, params):
        req_id = self.req_id
        self.req_id += 1
        msg = {
            "jsonrpc": "2.0",
            "id": req_id,
            "method": method,
            "params": params
        }
        loop = asyncio.get_running_loop()
        fut = loop.create_future()
        self.pending[req_id] = (fut, loop)
        
        body = json.dumps(msg).encode('utf-8')
        header = f"Content-Length: {len(body)}\r\n\r\n".encode('utf-8')
        self.proc.stdin.write(header + body)
        self.proc.stdin.flush()
        
        return await fut
        
    async def send_notification(self, method, params):
        if not self.proc: return
        msg = {
            "jsonrpc": "2.0",
            "method": method,
            "params": params
        }
        body = json.dumps(msg).encode('utf-8')
        header = f"Content-Length: {len(body)}\r\n\r\n".encode('utf-8')
        self.proc.stdin.write(header + body)
        self.proc.stdin.flush()

# Global LSP instances mapped by command
lsp_clients = {}

async def get_lsp_client(file_path: str):
    cmd = options = None
    if file_path.endswith((".js", ".jsx", ".ts", ".tsx")):
        cmd, options = typescript_server()
    elif file_path.endswith(".go"):
        cmd = "gopls"
    elif file_path.endswith(".rs"):
        cmd = "rust-analyzer"
    elif file_path.endswith((".c", ".cpp", ".cc", ".h", ".hpp")):
        cmd = "clangd"
    
    # Commands are never read from the project itself: opening a folder must not run its code
    if not cmd:
        return None
        
    if cmd not in lsp_clients:
        client = LSPClient(cmd, options)
        lsp_clients[cmd] = client
        try:
            await asyncio.wait_for(client.start(), timeout=60)
        except Exception as e:
            print(f"Failed to start LSP {cmd}: {e}")
            lsp_clients.pop(cmd, None)  # try again next time
            return None
            
    return lsp_clients[cmd]

LANGUAGE_IDS = {".js": "javascript", ".jsx": "javascriptreact", ".ts": "typescript", ".tsx": "typescriptreact",
                ".go": "go", ".rs": "rust", ".c": "c"}


def utf16_to_char_index(line: str, column: int) -> int:
    """RUN-31: the editor counts columns in UTF-16 units from 1 (an emoji is 2). Jedi counts characters from 0."""
    units = max(0, column - 1)
    for index, char in enumerate(line):
        units -= 2 if ord(char) > 0xFFFF else 1
        if units < 0:
            return index
    return len(line)


def log_failure(kind: str, error: Exception) -> None:
    """Report a failed request. ascii() so a Windows console cannot fail on non-English text (RUN-31)."""
    try:
        print(f"[lsp] {kind} failed: {ascii(error)}")
    except Exception:
        pass


def _python_answer(kind: str, msg: dict) -> dict:
    """Answer for a Python file. Jedi is slow, so call this in a thread."""
    path = msg.get("path", "")
    root = msg.get("root") or os.path.dirname(path)
    # Packages installed in the project's own virtual environment
    packages = [str(p) for v in (".venv", "venv") for p in [Path(root, v, "Lib", "site-packages")] if p.is_dir()]
    project = jedi.Project(root, added_sys_path=packages)
    code = msg.get("content", "")
    script = jedi.Script(code=code, path=path, project=project)
    line = msg.get("line", 1)
    lines = code.splitlines() or [""]
    text = lines[line - 1] if 0 < line <= len(lines) else ""
    column = utf16_to_char_index(text, msg.get("column", 1))
    if kind == "completion":
        found = script.complete(line, column)[:200]
        return {"completions": [
            {"label": c.name, "kind": c.type, "detail": c.description, "insertText": c.name} for c in found
        ]}
    if kind == "hover":
        names = script.help(line, column)
        text = names[0].docstring() if names else ""
        return {"hover": f"```python\n{text[:3000]}\n```" if text else ""}
    names = script.goto(line, column, follow_imports=True)
    return {"locations": [
        {"path": str(n.module_path), "line": n.line, "column": n.column + 1} for n in names if n.module_path and n.line
    ]}


def _hover_text(contents) -> str:
    if isinstance(contents, list):
        return "\n\n".join(_hover_text(c) for c in contents)
    return contents.get("value", "") if isinstance(contents, dict) else str(contents or "")


def _uri_to_path(uri: str) -> str:
    from urllib.parse import unquote, urlparse
    from urllib.request import url2pathname
    return url2pathname(unquote(urlparse(uri).path)) if uri.startswith("file:") else ""


async def _server_answer(kind: str, msg: dict) -> dict:
    """Answer from a language server, when one is installed for this kind of file."""
    path = msg.get("path", "")
    client = await get_lsp_client(path)
    if not client or not client.proc:
        return {}
    uri = Path(path).as_uri()
    # RUN-36: only the file being asked about stays open. A file left open keeps the copy we sent,
    # even after another program changes it; once closed, the server reads it from disk again.
    for other in [u for u in client.versions if u != uri]:
        del client.versions[other]
        await client.send_notification("textDocument/didClose", {"textDocument": {"uri": other}})
    version = client.versions[uri] = client.versions.get(uri, 0) + 1
    if version == 1:
        extension = os.path.splitext(path)[1].lower()
        await client.send_notification("textDocument/didOpen", {"textDocument": {
            "uri": uri, "languageId": LANGUAGE_IDS.get(extension, "cpp"), "version": version, "text": msg.get("content", "")}})
    else:
        await client.send_notification("textDocument/didChange", {
            "textDocument": {"uri": uri, "version": version}, "contentChanges": [{"text": msg.get("content", "")}]})

    response = await asyncio.wait_for(client.send_request(f"textDocument/{kind}", {
        "textDocument": {"uri": uri},
        "position": {"line": msg.get("line", 1) - 1, "character": msg.get("column", 1) - 1},
    }), timeout=4)
    result = response.get("result")
    if not result:
        return {}
    if kind == "completion":
        items = result.get("items", []) if isinstance(result, dict) else result
        return {"completions": [{
            "label": i.get("label"), "kind": "function" if i.get("kind") in (2, 3) else "variable",
            "detail": i.get("detail", ""), "insertText": i.get("insertText") or i.get("label"),
        } for i in items[:200]]}
    if kind == "hover":
        return {"hover": _hover_text(result.get("contents"))}
    locations = []
    for item in result if isinstance(result, list) else [result]:
        start = (item.get("range") or item.get("targetSelectionRange"))["start"]
        locations.append({"path": _uri_to_path(item.get("uri") or item.get("targetUri", "")),
                          "line": start["line"] + 1, "column": start["character"] + 1})
    return {"locations": locations}


@router.websocket("/ws")
async def lsp_websocket_endpoint(websocket: WebSocket):
    """Messages: {type: completion | hover | definition, id, path, root, content, line, column}"""
    if not await accept_websocket(websocket):
        return
    try:
        while True:
            msg = json.loads(await websocket.receive_text())
            kind = msg.get("type")
            answer = {}
            if kind in ("completion", "hover", "definition"):
                try:
                    if msg.get("path", "").lower().endswith(".py"):
                        answer = await asyncio.to_thread(_python_answer, kind, msg) if JEDI_AVAILABLE else {}
                    else:
                        answer = await _server_answer(kind, msg)
                except Exception as e:
                    log_failure(kind, e)
            await websocket.send_text(json.dumps({**answer, "type": f"{kind}_result", "id": msg.get("id")}))
    except WebSocketDisconnect:
        pass
