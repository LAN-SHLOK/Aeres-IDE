"""Chat answers: pictures reach the AI, and thinking models have room to answer."""

import asyncio
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from app.agents import codebase_agent
from app.rag_engine import ai_gateway
from app.server import app

client = TestClient(app)


@pytest.fixture
def ai(monkeypatch):
    """A fake AI. `ai.answers` are (content, finish_reason); every request lands in `ai.sent`."""
    fake = SimpleNamespace(sent=[], answers=[])

    async def create_chat(request, **kw):
        fake.sent.append(request)
        content, finish = fake.answers.pop(0) if fake.answers else ("ok", "stop")
        return SimpleNamespace(choices=[SimpleNamespace(finish_reason=finish, message=SimpleNamespace(content=content))])

    monkeypatch.setattr(ai_gateway, "create_chat", create_chat)
    monkeypatch.setattr(ai_gateway, "current_provider",
                        lambda: SimpleNamespace(model="big-model", fast_model="gpt-5-mini", vision_model="eyes-model"))
    monkeypatch.setattr(codebase_agent, "query_relevant_fix", lambda *a, **k: [])
    return fake


# AI-27: a picture added in Chat mode is sent to the vision model.
def test_chat_images_reach_the_ai(ai):
    r = client.post("/api/rag/query", json={"question": "What is wrong in this screenshot?", "images": ["AAAA"]})
    assert r.status_code == 200 and r.json()["answer"] == "ok"
    request = ai.sent[-1]
    assert request["model"] == "eyes-model"
    parts = request["messages"][-1]["content"]
    assert parts[0]["type"] == "text" and "screenshot" in parts[0]["text"]
    assert parts[1] == {"type": "image_url", "image_url": {"url": "data:image/jpeg;base64,AAAA"}}


def test_a_picture_without_words_is_still_asked_about(ai):
    client.post("/api/rag/query", json={"question": "", "images": ["data:image/png;base64,BBBB"]})
    parts = ai.sent[-1]["messages"][-1]["content"]
    assert "attached image" in parts[0]["text"] and parts[1]["image_url"]["url"] == "data:image/png;base64,BBBB"


def test_chat_without_images_stays_plain_text(ai):
    client.post("/api/rag/query", json={"question": "How does saving work here?"})
    assert ai.sent[-1]["model"] == "big-model" and isinstance(ai.sent[-1]["messages"][-1]["content"], str)


# AI-35: short jobs on a thinking model leave room for the thinking.
@pytest.mark.parametrize("model, thinking", [
    ("gpt-5-mini", True), ("o4-mini", True), ("openai/o3", True), ("gemini-2.5-flash", True),
    ("gemini-3-flash-preview", True), ("openai/gpt-oss-120b", True), ("deepseek-reasoner", True),
    ("gpt-4o", False), ("gpt-4.1-mini", False), ("gemini-2.0-flash", False), ("gpt-5-chat-latest", False),
    ("llama-3.3-70b-versatile", False),
])
def test_thinking_models_are_recognised(model, thinking):
    assert ai_gateway.thinks(model) is thinking


def test_a_commit_message_on_a_thinking_model_has_room(ai):
    asyncio.run(ai_gateway.ai_complete("sys", "diff", max_tokens=100, intelligence_level="fast"))
    request = ai.sent[-1]
    assert request["model"] == "gpt-5-mini"
    assert request["max_tokens"] >= 100 + ai_gateway.THINKING_ROOM and request["reasoning_effort"] == "low"


def test_an_empty_cut_off_answer_is_asked_again_with_more_room(ai):
    ai.answers = [("", "length"), ("feat: add login", "stop")]
    answer = asyncio.run(ai_gateway.ai_complete("sys", "diff", max_tokens=100, model="unknown-thinker"))
    assert answer == "feat: add login"
    assert len(ai.sent) == 2 and ai.sent[1]["max_tokens"] > ai.sent[0]["max_tokens"]


def test_a_normal_answer_is_not_asked_again(ai):
    assert asyncio.run(ai_gateway.ai_complete("sys", "x", max_tokens=100, model="gpt-4o")) == "ok"
    assert len(ai.sent) == 1 and ai.sent[0]["max_tokens"] == 100


# C7: a general question still tells the AI which files the open project has.
def test_a_general_question_gets_the_project_file_list(ai, tmp_path):
    (tmp_path / "web").mkdir()
    (tmp_path / "web" / "App.vue").write_text("<template></template>")
    (tmp_path / "start_server.py").write_text("print(1)")
    client.post("/api/rag/query", json={"question": "scan my codebase", "root_path": str(tmp_path)})
    user = ai.sent[-1]["messages"][-1]["content"]
    assert "Files In The Open Project" in user and "web/App.vue" in user and "start_server.py" in user
    assert "project is loaded" in ai.sent[-1]["messages"][0]["content"]
