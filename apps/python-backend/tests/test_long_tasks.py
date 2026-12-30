"""Long agent tasks against a local server that has the limits of a small Groq key."""

import asyncio
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

from app.agents import agent_loop
from app.agents.agent_tools import answer_request
from app.core.config import settings
from app.rag_engine import ai_client

LIMIT = 8000


@pytest.fixture
def groq_server(monkeypatch):
    """`replies` holds functions that get the request and return (status, headers, body)."""
    class Server(ThreadingHTTPServer):
        replies, requests, refused = [], [], 0

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers["content-length"])))
            size = len(json.dumps([body["messages"], body.get("tools")])) // 4 + body["max_tokens"]
            if size > LIMIT:
                server.refused += 1
                status, headers, answer = 413, {}, error(f"Request too large (TPM): Limit {LIMIT}, Requested {size}")
            else:
                server.requests.append(body)
                status, headers, answer = server.replies.pop(0)(body)
            data = json.dumps(answer).encode()
            self.send_response(status)
            for name, value in {"content-type": "application/json", "content-length": len(data), **headers}.items():
                self.send_header(name, str(value))
            self.end_headers()
            self.wfile.write(data)

    server = Server(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    monkeypatch.setenv("GROQ_BASE_URL", f"http://127.0.0.1:{server.server_port}")
    monkeypatch.setattr(agent_loop, "query_relevant_fix", lambda *a, **k: [])
    ai_client._tokens_per_minute.clear()
    ai_client._used_up_until.clear()
    yield server
    server.shutdown()


def error(message):
    return {"error": {"message": message, "type": "tokens", "code": "rate_limit_exceeded"}}


def says(content=None, finish="stop", **tool):
    message = {"role": "assistant", "content": content}
    if tool:
        name = tool.pop("tool")
        message["tool_calls"] = [{"id": "c1", "type": "function", "function": {"name": name, "arguments": json.dumps(tool)}}]
    body = {"id": "x", "object": "chat.completion", "created": 1, "model": "m",
            "choices": [{"index": 0, "finish_reason": finish, "message": message}]}
    return lambda request: (200, {"x-ratelimit-limit-tokens": LIMIT}, body)


def limited(seconds):
    return lambda request: (429, {"retry-after": seconds}, error("Rate limit reached"))


def run(root, approve=True, **options):
    async def collect():
        steps = []
        async for step in agent_loop.run_agent_loop(
            instruction="THE TASK", context="", file_path="", root_path=str(root), **options
        ):
            steps.append(step)
            if step["type"] == "needs_confirm":
                assert answer_request(step["id"], approve, "")
        return steps
    return asyncio.run(asyncio.wait_for(collect(), 50))


def texts(steps, kind):
    return [s["content"] for s in steps if s["type"] == kind]


def test_long_task_fits_a_small_key_and_finishes(groq_server, tmp_path):
    for i in range(30):
        (tmp_path / f"f{i}.txt").write_text(f"file {i}\n" + "some words here\n" * 600)
    groq_server.replies = [says(tool="read_file", file_path=f"f{i}.txt") for i in range(30)] + [says("all done")]
    steps = run(tmp_path)
    assert texts(steps, "message") == ["all done"] and not texts(steps, "error")
    assert groq_server.refused <= 1  # only the first request, before the limit is known
    last = json.dumps(groq_server.requests[-1]["messages"])
    assert "THE TASK" in last and "Progress so far" in last and "f29.txt" in last
    assert min(r["max_tokens"] for r in groq_server.requests) > 2000  # room to write code


def test_waits_for_the_minute_limit(groq_server, tmp_path):
    groq_server.replies = [limited(1), says("done")]
    steps = run(tmp_path)
    assert texts(steps, "message") == ["done"]
    assert any("Continuing by itself" in t for t in texts(steps, "thinking"))


def test_daily_limit_uses_the_smaller_model_then_reports(groq_server, tmp_path):
    groq_server.replies = [limited(5000), says(tool="list_directory", path="."), limited(5000)]
    steps = run(tmp_path)
    assert [r["model"] for r in groq_server.requests] == [settings.GROQ_MODEL] + [settings.GROQ_FAST_MODEL] * 2
    assert "not finished" in texts(steps, "message")[0]
    assert "rate limit" in texts(steps, "error")[0] and "83 minutes" in texts(steps, "error")[0]


def test_cut_off_and_empty_answers_are_continued(groq_server, tmp_path):
    groq_server.replies = [says("half an ans", finish="length"), says(""), says("done")]
    assert texts(run(tmp_path), "message") == ["done"]


@pytest.mark.parametrize("approve, last", [(True, "done"), (False, "You chose to stop here.")])
def test_asks_before_going_past_the_step_limit(groq_server, tmp_path, approve, last):
    groq_server.replies = [says(tool="list_directory", path=".") for _ in range(3)] + [says("done")]
    steps = run(tmp_path, approve, max_iterations=3)
    assert texts(steps, "message")[0].startswith(last)


def test_long_file_can_be_read_in_parts(tmp_path):
    (tmp_path / "a.txt").write_text("\n".join(f"line {i}" for i in range(1, 2001)))
    seen, start = [], 1
    while start:
        part = agent_loop.execute_read_file({"file_path": "a.txt", "start_line": start}, str(tmp_path), 4000)
        assert len(part) < 4500
        seen += [line for line in part.split("\n") if line.startswith("line ")]
        start = int(part.split("start_line=")[1].split(" ")[0]) if "start_line=" in part else 0
    assert seen == [f"line {i}" for i in range(1, 2001)]


# AI-30: Gemini 3 needs the thought signature of each tool call back in the next request.
def test_tool_call_extras_go_back_to_the_ai(groq_server, tmp_path):
    first = says(tool="list_directory", path=".")
    def with_signature(request):
        status, headers, body = first(request)
        body["choices"][0]["message"]["tool_calls"][0]["extra_content"] = {"google": {"thought_signature": "SIG-123"}}
        return status, headers, body
    groq_server.replies = [with_signature, says("done")]
    steps = run(tmp_path)
    assert texts(steps, "message") == ["done"]
    sent = [m for m in groq_server.requests[1]["messages"] if m.get("tool_calls")][0]["tool_calls"][0]
    assert sent["extra_content"] == {"google": {"thought_signature": "SIG-123"}}
    assert sent["function"]["name"] == "list_directory"


# AI-29: an account without credit is reported at once, not waited on like a rate limit.
@pytest.mark.parametrize("status, message, code", [
    (429, "You exceeded your current quota, please check your plan and billing details.", "insufficient_quota"),
    (402, "Insufficient Balance", None),
    (400, "Your credit balance is too low to access the Anthropic API.", None),
])
def test_no_credit_is_reported_at_once(groq_server, tmp_path, status, message, code):
    import time
    body = {"error": {"message": message, "type": "insufficient_quota", "code": code}}
    groq_server.replies = [lambda request: (status, {}, body)] * 5
    started = time.monotonic()
    steps = run(tmp_path)
    assert time.monotonic() - started < 5
    assert len(groq_server.requests) == 1
    assert "no credit left" in texts(steps, "error")[0]
    assert not any("Continuing by itself" in t for t in texts(steps, "thinking"))
