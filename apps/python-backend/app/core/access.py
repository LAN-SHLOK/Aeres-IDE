"""Who may talk to this backend: only the Aeres IDE window, never a web page."""

import hmac
import logging
import os
import re
import secrets
import sys

from fastapi import WebSocket
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Receive, Scope, Send

ALLOWED_ORIGINS = ["tauri://localhost", "http://tauri.localhost", "https://tauri.localhost"]
if not getattr(sys, "frozen", False):
    ALLOWED_ORIGINS += ["http://127.0.0.1:5174", "http://localhost:5174"]

# The desktop app creates a new secret at every start and passes it here.
# It is empty when a developer runs main.py by hand.
SESSION_TOKEN = os.environ.pop("AERES_SESSION_TOKEN", "")

# The preview iframe cannot send headers, so its proxy links carry this key instead.
PREVIEW_KEY = secrets.token_urlsafe(24)

PUBLIC_PATHS = {"/", "/api/health"}


# Uvicorn logs the address of every WebSocket and request, and the desktop app keeps that output in a
# log file. The session token (WebSockets) and the preview key (proxy links) travel in the address.
_SECRET_IN_URL = re.compile(r"([?&](?:token|key)=)[^&\s\"']+", re.IGNORECASE)


def redact(text: str) -> str:
    return _SECRET_IN_URL.sub(r"\1***", text)


class RedactSecrets(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        try:
            message = record.getMessage()
        except Exception:
            return True
        cleaned = redact(message)
        if cleaned != message:
            record.msg, record.args = cleaned, None
        return True


_redactor = RedactSecrets()


def install_log_redaction() -> None:
    """On uvicorn's loggers and their handlers. Called again at startup, after uvicorn set up logging."""
    for name in ("uvicorn", "uvicorn.error", "uvicorn.access"):
        logger = logging.getLogger(name)
        for target in (logger, *logger.handlers):
            if _redactor not in target.filters:
                target.addFilter(_redactor)


install_log_redaction()


def origin_allowed(origin: str | None) -> bool:
    # Browsers always send Origin for cross-site calls and WebSockets; local tools send none
    return origin is None or origin in ALLOWED_ORIGINS


def token_valid(token: str | None) -> bool:
    return not SESSION_TOKEN or hmac.compare_digest((token or "").encode(), SESSION_TOKEN.encode())


async def accept_websocket(websocket: WebSocket) -> bool:
    """Accept a WebSocket from the IDE window. Refuse and return False for anything else."""
    if origin_allowed(websocket.headers.get("origin")) and token_valid(websocket.query_params.get("token")):
        await websocket.accept()
        return True
    await websocket.close(code=1008)
    return False


class AccessMiddleware:
    """Reject HTTP calls from other origins or without the session token."""

    def __init__(self, app: ASGIApp):
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "http" and scope["method"] != "OPTIONS":
            headers = {k.decode("latin-1"): v.decode("latin-1") for k, v in scope["headers"]}
            path = scope["path"]
            is_preview = path.startswith("/api/proxy") and scope["method"] == "GET" and "x-proxy-target" not in headers
            if not origin_allowed(headers.get("origin")) or not (
                path in PUBLIC_PATHS or is_preview or token_valid(headers.get("x-aeres-token"))
            ):
                await JSONResponse({"detail": "Not allowed"}, status_code=403)(scope, receive, send)
                return
        await self.app(scope, receive, send)
