"""Safety helpers for the agent: user approval, command running and access limits."""

import asyncio
import ipaddress
import os
import socket
import subprocess
import urllib.parse
import urllib.request
from typing import Dict, Tuple

APPROVAL_TIMEOUT = 600  # seconds the agent waits for the user
COMMAND_TIMEOUT = 120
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


async def run_command(command: str, cwd: str) -> str:
    """Run an approved shell command without blocking the server. Stops it if the agent is interrupted."""
    options = {"creationflags": subprocess.CREATE_NO_WINDOW} if os.name == "nt" else {"start_new_session": True}
    try:
        proc = subprocess.Popen(
            command, shell=True, cwd=cwd, stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            text=True, encoding="utf-8", errors="replace", **options,
        )
    except OSError as e:
        return f"[Command error: {e}]"

    def communicate():
        try:
            return proc.communicate(timeout=COMMAND_TIMEOUT)
        except subprocess.TimeoutExpired:
            _kill_tree(proc)
            out, err = proc.communicate()
            return out, f"{err}\n[Command stopped after {COMMAND_TIMEOUT} seconds]"

    try:
        out, err = await asyncio.to_thread(communicate)
    except asyncio.CancelledError:
        _kill_tree(proc)
        raise
    # The end of the output holds the error message, so keep that part
    text = out[-3000:]
    if err.strip():
        text += "\n[STDERR]\n" + err[-1500:]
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
