"""The AI that the user chose in Settings is used everywhere, and problems are explained."""

import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest
from fastapi.testclient import TestClient

from app.core.config import settings
from app.rag_engine import ai_client
from app.server import app

client = TestClient(app)


@pytest.fixture
def server():
    """Like a strict new model: it refuses `max_tokens` and `temperature`."""
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def answer(self, status, body):
            data = json.dumps(body).encode()
            self.send_response(status)
            self.send_header("content-type", "application/json")
            self.send_header("content-length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_GET(self):
            self.server.seen.append((self.path, self.headers["authorization"], None))
            self.answer(200, {"object": "list", "data": [{"id": "models/b", "object": "model"}, {"id": "a", "object": "model"}]})

        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers["content-length"])))
            self.server.seen.append((self.path, self.headers["authorization"], body))
            if self.headers["authorization"] == "Bearer wrong":
                return self.answer(401, {"error": {"message": "bad key"}})
            for option, message in (("max_tokens", "Use 'max_completion_tokens' instead of 'max_tokens'."), ("temperature", "'temperature' is not supported.")):
                if option in body:
                    return self.answer(400, {"error": {"message": message, "param": option}})
            self.answer(200, {"id": "x", "object": "chat.completion", "created": 1, "model": body["model"], "choices": [
                {"index": 0, "finish_reason": "stop", "message": {"role": "assistant", "content": '{"a": 1}'}}]})

    s = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    s.seen = []
    s.url = f"http://127.0.0.1:{s.server_port}/v1"
    threading.Thread(target=s.serve_forever, daemon=True).start()
    ai_client._tokens_per_minute.clear()
    yield s
    s.shutdown()


def headers(server, **changes):
    values = {"name": "My%20AI", "url": server.url, "key": "k%2B1", "model": "big", "fast-model": "small", **changes}
    return {f"x-ai-{k}": v for k, v in values.items()}


def test_other_provider_answers_and_unknown_options_are_left_out(server):
    r = client.post("/api/ai/generate-api-payload", json={"method": "POST", "url": "/x"}, headers=headers(server))
    assert r.json() == {"payload": {"a": 1}}
    path, key, body = server.seen[-1]
    assert (path, key, body["model"]) == ("/v1/chat/completions", "Bearer k+1", "big")
    assert "max_completion_tokens" in body and "temperature" not in body


def test_short_jobs_use_the_fast_model(server):
    client.post("/api/git/generate-commit", json={"diff": "+x"}, headers=headers(server))
    assert server.seen[-1][2]["model"] == "small"


def test_models_are_listed(server):
    assert client.get("/api/ai/models", headers=headers(server)).json() == {"models": ["a", "b"]}


def test_groq_key_and_model_from_settings(server, monkeypatch):
    monkeypatch.setenv("GROQ_BASE_URL", server.url)
    client.get("/api/ai/test", headers={"x-ai-key": "mine", "x-ai-model": "chosen"})
    assert server.seen[-1][0] == "/v1/openai/v1/chat/completions"
    assert (server.seen[-1][1], server.seen[-1][2]["model"]) == ("Bearer mine", "chosen")


def test_the_groq_key_never_goes_to_another_provider(server, monkeypatch):
    monkeypatch.setattr(settings, "GROQ_API_KEY", "groq-secret")
    client.get("/api/ai/test", headers=headers(server, key=""))
    assert all("groq-secret" not in (key or "") for _, key, _ in server.seen)


@pytest.mark.parametrize("changes, message", [
    ({"key": "wrong"}, "does not accept your API key"),
    ({"url": "http://127.0.0.1:9/v1"}, "did not answer"),
    ({"url": "http://example.com/v1"}, "https://"),
    ({"url": "https://example.com/v1", "key": ""}, "no API key"),
    ({"model": "", "fast-model": ""}, "No AI model"),
])
def test_problems_are_explained(server, changes, message):
    r = client.get("/api/ai/test", headers=headers(server, **changes))
    assert r.status_code == 400 and message in r.json()["detail"], r.text
