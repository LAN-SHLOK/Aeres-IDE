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
