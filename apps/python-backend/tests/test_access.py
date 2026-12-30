import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from app.core import access
from app.server import app

client = TestClient(app)


@pytest.fixture
def token(monkeypatch):
    monkeypatch.setattr(access, "SESSION_TOKEN", "secret-token")
    return "secret-token"


def test_other_websites_are_refused():
    r = client.get("/api/health", headers={"origin": "https://evil.example"})
    assert r.status_code == 403


def test_token_is_needed(token):
    url = "/api/preview-key"
    assert client.get(url).status_code == 403
    assert client.get(url, headers={"x-aeres-token": "wrong"}).status_code == 403
    assert client.get(url, headers={"x-aeres-token": token}).status_code == 200
    assert client.get("/api/health").status_code == 200


@pytest.mark.parametrize("path", ["/api/lsp/ws", "/api/debug/dap/ws"])
def test_websockets_are_guarded(token, path):
    for url, origin in [(path, "http://tauri.localhost"), (f"{path}?token={token}", "https://evil.example")]:
        with pytest.raises(WebSocketDisconnect):
            with client.websocket_connect(url, headers={"origin": origin}) as ws:
                ws.receive_text()
    with client.websocket_connect(f"{path}?token={token}", headers={"origin": "http://tauri.localhost"}):
        pass


def test_session_token_is_hidden_in_uvicorn_logs(caplog):
    """SEC-27: the WebSocket address carries the token, and the app keeps uvicorn's output in a log file."""
    import logging

    from app.core.access import install_log_redaction, redact

    install_log_redaction()
    with caplog.at_level(logging.INFO, logger="uvicorn.error"):
        logging.getLogger("uvicorn.error").info('%s - "WebSocket %s" [accepted]', "127.0.0.1:5", "/api/lsp/ws?token=abc123")
    assert "abc123" not in caplog.text and "?token=***" in caplog.text
    assert redact("/proxy/3000/x?a=1&key=zz") == "/proxy/3000/x?a=1&key=***"
