"""AI usage is counted per profile, day and model, kept for 90 days, and compared with limits."""

import json
import time
from datetime import datetime, timedelta
from types import SimpleNamespace

import openai
import pytest
from fastapi.testclient import TestClient

from app.core import usage
from app.core.ai_provider import Provider, _chosen
from app.rag_engine import ai_client
from app.server import app

client = TestClient(app)


@pytest.fixture(autouse=True)
def ledger(tmp_path, monkeypatch):
    path = tmp_path / "usage.json"
    monkeypatch.setattr(usage, "ledger_path", lambda: str(path))
    return path


def stamp(days_ago=0, hour=12):
    day = datetime.now().replace(hour=hour, minute=0, second=0, microsecond=0) - timedelta(days=days_ago)
    return day.timestamp()


# ---------- ledger ----------

def test_calls_are_added_up_per_day_and_model(ledger):
    usage.record("Groq", "big", 100, 20, profile="a@x.io", now=stamp())
    usage.record("Groq", "big", 50, 5, profile="a@x.io", now=stamp())
    usage.record("Groq", "small", 10, 1, profile="a@x.io", now=stamp())
    usage.record("Groq", "big", 1, 1, profile="a@x.io", now=stamp(1))
    usage.record("Groq", "big", 999, 1, profile="other", now=stamp())

    days = json.loads(ledger.read_text())["profiles"]["a@x.io"]["days"]
    assert len(days) == 2
    big = days[datetime.fromtimestamp(stamp()).date().isoformat()]["Groq|big"]
    assert (big["prompt_tokens"], big["completion_tokens"], big["total_tokens"], big["requests"]) == (150, 25, 175, 2)

    result = usage.summary(30, profile="a@x.io", now=stamp())
    assert result["profile"] == "a@x.io"
    assert len(result["days"]) == 3
    totals = {t["model"]: t for t in result["totals_by_model"]}
    assert totals["big"]["total_tokens"] == 177 and totals["big"]["requests"] == 3
    assert totals["small"]["total_tokens"] == 11
    assert usage.summary(1, profile="a@x.io", now=stamp())["days"][0]["day"] == datetime.fromtimestamp(stamp()).date().isoformat()


def test_estimates_and_limit_hits_are_counted_separately():
    usage.record("Groq", "big", 30, 10, estimated=True, profile="p", now=stamp())
    usage.record("Groq", "big", requests=0, total_tokens=0, limit_hit=True, profile="p", now=stamp())
    row = usage.summary(1, profile="p", now=stamp())["days"][0]
    assert row["estimated_tokens"] == 40 and row["total_tokens"] == 40
    assert row["requests"] == 1 and row["limit_hits"] == 1


def test_only_90_days_are_kept(ledger):
    usage.record("Groq", "big", 1, 1, profile="p", now=stamp(120))
    usage.record("Groq", "big", 1, 1, profile="p", now=stamp(89))
    usage.record("Groq", "big", 1, 1, profile="p", now=stamp())
    days = json.loads(ledger.read_text())["profiles"]["p"]["days"]
    assert len(days) == 2
    assert min(days) == datetime.fromtimestamp(stamp(89)).date().isoformat()


def test_a_broken_file_is_set_aside(ledger):
    ledger.write_text("{not json")
    assert usage.summary(profile="p")["days"] == []
    usage.record("Groq", "big", 1, 2, profile="p")
    assert usage.summary(profile="p")["days"][0]["total_tokens"] == 3
    assert (ledger.parent / "usage.json.bad").read_text() == "{not json"

    ledger.write_text("[1, 2]")  # valid JSON, wrong shape
    assert usage.summary(profile="p")["days"] == []


# ---------- limits ----------

def today(tokens=0, requests=0, **extra):
    return {"total_tokens": tokens, "requests": requests, **extra}


def test_percent_and_state_from_user_limits():
    now = time.time()
    limit = {"daily_tokens": 1000, "daily_requests": 10}
    assert usage.percent_used(today(500, 1), limit, None, now) == 50.0
    assert usage.percent_used(today(100, 8), limit, None, now) == 80.0  # the larger of the two
    assert usage.usage_state(79.9, today(), now) == "ok"
    assert usage.usage_state(80, today(), now) == "near"
    assert usage.usage_state(100, today(), now) == "reached"
    assert usage.usage_state(None, today(), now) == "ok"
    assert usage.usage_state(10, today(used_up=1, used_up_until=now + 600), now) == "reached"
    assert usage.usage_state(10, today(used_up=1, used_up_until=now - 1), now) == "ok"


def test_percent_from_a_fresh_provider_snapshot():
    now = time.time()
    snap = {"limit_requests": 1000, "remaining_requests": 150, "limit_tokens": 6000, "remaining_tokens": 5000, "seen": now - 30}
    assert usage.percent_used(today(), None, snap, now) == 85.0
    assert usage.percent_used(today(), None, {**snap, "seen": now - 600}, now) is None  # old
    assert usage.percent_used(today(), None, {**snap, "seen": now - 600, "reset_requests_seconds": 86400}, now) == 85.0
    # The user's own limit wins over the provider's numbers
    assert usage.percent_used(today(10), {"daily_tokens": 100}, snap, now) == 10.0


def test_header_snapshot():
    headers = {
        "x-ratelimit-limit-requests": "14400", "x-ratelimit-remaining-requests": "14370",
        "x-ratelimit-limit-tokens": "6000", "x-ratelimit-remaining-tokens": "5997",
        "x-ratelimit-reset-requests": "2m59.56s", "x-ratelimit-reset-tokens": "450ms",
    }
    snap = usage.snapshot_from_headers(headers, now=5)
    assert snap["limit_requests"] == 14400 and snap["remaining_tokens"] == 5997
    assert snap["reset_requests"] == "2m59.56s" and snap["reset_requests_seconds"] == pytest.approx(179.56)
    assert snap["reset_tokens_seconds"] == pytest.approx(0.45)
    assert snap["seen"] == 5
    assert usage.snapshot_from_headers({"content-type": "application/json"}) is None
    assert usage.snapshot_from_headers(None) is None
    assert usage.parse_reset("1h2m3s") == 3723
    assert usage.parse_reset("12") == 12
    assert usage.parse_reset("soon") is None


# ---------- endpoints ----------

def test_endpoints_use_the_profile_header():
    me = {"x-aeres-profile": "Me%40Mail.com"}
    usage.record("Groq", "big", 400, 400, profile="me@mail.com")

    r = client.put("/api/usage/limits", json={"provider": "Groq", "model": "big", "daily_tokens": 1000, "daily_requests": None}, headers=me)
    assert r.status_code == 200 and r.json()["limit"] == {"daily_tokens": 1000, "daily_requests": None}

    body = client.get("/api/usage?days=7", headers=me).json()
    assert body["profile"] == "me@mail.com"
    assert body["days"][0]["total_tokens"] == 800
    model = body["today_by_model"][0]
    assert model["limit"]["daily_tokens"] == 1000
    assert model["percent_used"] == 80.0 and model["state"] == "near"

    state = client.get("/api/usage/state", headers=me).json()
    assert state["state"] == "near" and state["models"][0]["model"] == "big"

    # Another profile sees nothing, and the default profile is "local"
    assert client.get("/api/usage").json() == {"profile": "local", "days": [], "totals_by_model": [], "today_by_model": []}

    assert client.delete("/api/usage", headers=me).json()["cleared"] is True
    body = client.get("/api/usage", headers=me).json()
    assert body["days"] == []
    assert body["today_by_model"][0]["limit"]["daily_tokens"] == 1000  # limits stay
    assert body["today_by_model"][0]["state"] == "ok"

    # Both limits empty removes the limit
    client.put("/api/usage/limits", json={"provider": "Groq", "model": "big"}, headers=me)
    assert client.get("/api/usage", headers=me).json()["today_by_model"] == []

    assert client.get("/api/usage?days=0").status_code == 422
    assert client.put("/api/usage/limits", json={"provider": "Groq", "model": "big", "daily_tokens": -1}).status_code == 422


# ---------- create_chat ----------

class FakeRaw:
    def __init__(self, parsed, headers=None):
        self._parsed, self.headers = parsed, headers or {}

    def parse(self):
        return self._parsed


class FakeStream:
    def __init__(self, chunks):
        self.chunks = chunks

    async def __aiter__(self):
        for chunk in self.chunks:
            yield chunk


def fake_client(monkeypatch, respond):
    seen = []

    async def create(**body):
        seen.append(body)
        return respond(body, len(seen))

    fake = SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(with_raw_response=SimpleNamespace(create=create))))
    monkeypatch.setattr(ai_client, "make_client", lambda provider: fake)
    return seen


@pytest.fixture
def provider():
    ai_client._refused.clear()
    ai_client._tokens_per_minute.clear()
    ai_client._used_up_until.clear()
    token = _chosen.set(Provider("Groq", "https://api.groq.com/openai/v1", "k", "big", "small", "big"))
    usage.set_profile("tester")
    yield
    _chosen.reset(token)
    usage.set_profile("")


def message(content, usage_numbers=None):
    choice = SimpleNamespace(finish_reason="stop", message=SimpleNamespace(content=content, tool_calls=None))
    return SimpleNamespace(choices=[choice], usage=usage_numbers)


async def test_create_chat_records_usage_and_headers(monkeypatch, provider):
    numbers = SimpleNamespace(prompt_tokens=12, completion_tokens=3, total_tokens=15)
    headers = {"x-ratelimit-limit-tokens": "6000", "x-ratelimit-remaining-tokens": "100", "x-ratelimit-reset-tokens": "1s"}
    fake_client(monkeypatch, lambda body, n: FakeRaw(message("hi", numbers), headers))
    await ai_client.create_chat({"model": "big", "messages": [{"role": "user", "content": "hello"}], "max_tokens": 100})

    model = usage.summary(1)["today_by_model"][0]
    assert usage.summary(1)["profile"] == "tester"
    assert (model["model"], model["total_tokens"], model["requests"], model["estimated_tokens"]) == ("big", 15, 1, 0)
    assert model["provider_limit"]["remaining_tokens"] == 100
    assert model["state"] == "near"  # 98% of the tokens per minute are used


async def test_create_chat_estimates_when_no_usage(monkeypatch, provider):
    fake_client(monkeypatch, lambda body, n: FakeRaw(message("x" * 300)))
    await ai_client.create_chat({"model": "big", "messages": [{"role": "user", "content": "hello"}], "max_tokens": 100})
    row = usage.summary(1)["days"][0]
    assert row["estimated_tokens"] == row["total_tokens"] > 100


async def test_streams_ask_for_usage_and_record_the_last_chunk(monkeypatch, provider):
    def chunk(text=None, numbers=None):
        choices = [SimpleNamespace(delta=SimpleNamespace(content=text))] if text is not None else []
        return SimpleNamespace(choices=choices, usage=numbers)

    numbers = SimpleNamespace(prompt_tokens=7, completion_tokens=2, total_tokens=9)
    seen = fake_client(monkeypatch, lambda body, n: FakeRaw(FakeStream([chunk("a"), chunk("b"), chunk(numbers=numbers)])))

    from app.rag_engine.ai_gateway import stream_chat
    text = "".join([part async for part in stream_chat("sys", "user")])
    assert text == "ab"
    assert seen[0]["stream_options"] == {"include_usage": True}
    row = usage.summary(1)["days"][0]
    assert (row["total_tokens"], row["requests"], row["estimated_tokens"]) == (9, 1, 0)


async def test_a_provider_that_refuses_stream_options_gets_none(monkeypatch, provider):
    import httpx

    def respond(body, n):
        if "stream_options" in body:
            response = httpx.Response(400, request=httpx.Request("POST", "https://x"))
            raise openai.BadRequestError("Unrecognized request argument supplied: stream_options", response=response, body=None)
        return FakeRaw(FakeStream([SimpleNamespace(choices=[SimpleNamespace(delta=SimpleNamespace(content="hey"))], usage=None)]))

    seen = fake_client(monkeypatch, respond)
    from app.rag_engine.ai_gateway import stream_chat
    assert "".join([p async for p in stream_chat("sys", "user")]) == "hey"
    assert "stream_options" in seen[0] and "stream_options" not in seen[1]
    assert usage.summary(1)["days"][0]["estimated_tokens"] > 0

    # Next time it is left out at once
    assert "".join([p async for p in stream_chat("sys", "user")]) == "hey"
    assert "stream_options" not in seen[2] and len(seen) == 3


async def test_a_used_up_key_is_recorded(monkeypatch, provider):
    import httpx

    def respond(body, n):
        response = httpx.Response(429, headers={"retry-after": "3600"}, request=httpx.Request("POST", "https://x"))
        raise openai.RateLimitError("used up", response=response, body=None)

    fake_client(monkeypatch, respond)
    with pytest.raises(RuntimeError):
        await ai_client.create_chat({"model": "big", "messages": [{"role": "user", "content": "hi"}], "max_tokens": 10})
    models = {m["model"]: m for m in usage.summary(1)["today_by_model"]}
    assert models["big"]["limit_hits"] == 1 and models["big"]["state"] == "reached"
    assert models["small"]["limit_hits"] == 1  # the smaller model was tried next
    assert usage.state()["state"] == "reached"
