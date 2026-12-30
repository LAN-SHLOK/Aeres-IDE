"""Who may talk to this backend: only the Aeres IDE window, never a web page."""

import hmac
import os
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
