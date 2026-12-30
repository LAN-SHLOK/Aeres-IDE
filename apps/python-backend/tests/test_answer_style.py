import asyncio

from app.agents import codebase_agent
from app.agents.codebase_agent import CodebaseAgent, answer_layout
from app.core.models import RagQueryRequest


def test_layouts_differ_and_unknown_falls_back():
    assert "### In short" in answer_layout("organised")
    assert "five short lines" in answer_layout("short")
    assert "Watch out" in answer_layout("detailed")
    assert answer_layout("nonsense") == answer_layout("organised")
    assert answer_layout(None) == answer_layout("organised")


def test_request_defaults_to_organised():
    assert RagQueryRequest(question="x").answer_style == "organised"


def test_chosen_style_reaches_the_system_prompt(monkeypatch):
    seen = {}

    async def fake_complete(system_prompt, user_prompt, **kwargs):
        seen["system"] = system_prompt
        return "ok"

    monkeypatch.setattr(codebase_agent, "ai_complete", fake_complete)
    agent = CodebaseAgent(root_path=None)
    assert asyncio.run(agent.answer_question("hello", style="short")) == "ok"
    assert answer_layout("short") in seen["system"]
    asyncio.run(agent.answer_question("hello"))
    assert answer_layout("organised") in seen["system"]
