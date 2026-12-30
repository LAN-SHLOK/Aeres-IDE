"""Safety helpers for the agent: user approval, command running and access limits."""

import asyncio
import collections
import ipaddress
import os
import socket
import subprocess
import threading
import urllib.parse
import urllib.request
from typing import Dict, Tuple

APPROVAL_TIMEOUT = 600  # seconds the agent waits for the user
COMMAND_TIMEOUT = 120
OUTPUT_GRACE = 2  # seconds to collect the last output after the command has ended
MAX_DOWNLOAD = 2_000_000

# Questions the agent is waiting on: tool call id -> future holding (approved, text)
_pending: Dict[str, "asyncio.Future[Tuple[bool, str]]"] = {}


def open_request(request_id: str) -> None:
    """Register a question. Call this before showing it, so a fast answer is not lost."""
    _pending[request_id] = asyncio.get_running_loop().create_future()


async def wait_for_answer(request_id: str) -> Tuple[bool, str]:
    try:
        return await asyncio.wait_for(_pending[request_id], APPROVAL_TIMEOUT)
    except asyncio.TimeoutError:
        return False, "Timed out waiting for the user"
    finally:
        _pending.pop(request_id, None)


def answer_request(request_id: str, approved: bool, text: str) -> bool:
    future = _pending.get(request_id)
    if future is None or future.done():
        return False
    future.set_result((approved, text))
    return True


def resolve_in_workspace(path: str, root_path: str) -> str:
    """Absolute path for a tool argument. Raises PermissionError outside the workspace."""
    root = os.path.realpath(root_path)
    target = os.path.realpath(os.path.join(root, path or ""))
    try:
        inside = os.path.normcase(os.path.commonpath([root, target])) == os.path.normcase(root)
    except ValueError:  # different drives on Windows
        inside = False
    if not inside:
        raise PermissionError(f"Not allowed: {path} is outside the open project folder")
    return target


def _kill_tree(proc: subprocess.Popen) -> None:
    if os.name == "nt":
        # The shell's child processes keep running if only the shell is stopped
        subprocess.run(["taskkill", "/F", "/T", "/PID", str(proc.pid)], capture_output=True)
    else:
        import signal
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass


class _Tail:
    """The last `limit` bytes a program wrote. Filled by a reader thread."""

    def __init__(self, limit: int):
        self.parts, self.size, self.limit = collections.deque(), 0, limit
        self.lock = threading.Lock()

    def read_all(self, pipe) -> None:
        fd = pipe.fileno()
        try:
            # os.read returns what is there now, so nothing waits for a full buffer
            while chunk := os.read(fd, 65536):
                with self.lock:
                    self.parts.append(chunk)
                    self.size += len(chunk)
                    while self.size - len(self.parts[0]) >= self.limit:
                        self.size -= len(self.parts.popleft())
        except OSError:
            pass
        finally:
            pipe.close()

    def text(self) -> str:
        with self.lock:
            return b"".join(self.parts)[-self.limit:].decode("utf-8", errors="replace")


async def run_command(command: str, cwd: str) -> str:
    """Run an approved shell command without blocking the server. Stops it if the agent is interrupted.

    It waits for the shell, not for the output pipes: a program started in the background,
    such as a dev server, keeps the pipes open long after the command itself has finished.
    """
    options = {"creationflags": subprocess.CREATE_NO_WINDOW} if os.name == "nt" else {"start_new_session": True}
    try:
        proc = subprocess.Popen(
            command, shell=True, cwd=cwd, stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, **options,
        )
    except OSError as e:
        return f"[Command error: {e}]"
    out, err = _Tail(3000), _Tail(1500)  # the end holds the error message, so keep that part
    readers = [threading.Thread(target=tail.read_all, args=(pipe,), daemon=True)
               for tail, pipe in ((out, proc.stdout), (err, proc.stderr))]
    for reader in readers:
        reader.start()

    def wait():
        notes = []
        try:
            proc.wait(timeout=COMMAND_TIMEOUT)
        except subprocess.TimeoutExpired:
            _kill_tree(proc)
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                pass
            notes.append(f"[Command stopped after {COMMAND_TIMEOUT} seconds]")
        for reader in readers:
            reader.join(OUTPUT_GRACE)
        if any(reader.is_alive() for reader in readers):
            notes.append("[A program started by this command is still running in the background. "
                         "Output it writes from now on is not shown.]")
        return notes

    try:
        notes = await asyncio.to_thread(wait)
    except asyncio.CancelledError:
        _kill_tree(proc)
        raise
    text = out.text()
    if err.text().strip():
        text += "\n[STDERR]\n" + err.text()
    for note in notes:
        text += "\n" + note
    return f"{text}\n[Exit code: {proc.returncode}]".strip()


def check_public_url(url: str) -> None:
    """Allow only http(s) addresses on the public internet, never this PC or the local network."""
    parts = urllib.parse.urlparse(url)
    if parts.scheme not in ("http", "https") or not parts.hostname:
        raise ValueError("Only http and https addresses are allowed")
    port = parts.port or (443 if parts.scheme == "https" else 80)
    for info in socket.getaddrinfo(parts.hostname, port, type=socket.SOCK_STREAM):
        if not ipaddress.ip_address(info[4][0].split("%")[0]).is_global:
            raise ValueError("Addresses on this computer or the local network are not allowed")


class _CheckedRedirects(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        check_public_url(newurl)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def fetch_public_url(url: str) -> str:
    check_public_url(url)
    request = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 Aeres/1.0"})
    with urllib.request.build_opener(_CheckedRedirects).open(request, timeout=10) as response:
        charset = response.headers.get_content_charset() or "utf-8"
        return response.read(MAX_DOWNLOAD).decode(charset, errors="replace")
