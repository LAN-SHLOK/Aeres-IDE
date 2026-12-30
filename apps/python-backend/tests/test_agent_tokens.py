"""The agent spends fewer tokens per step, so it lasts longer on small per-minute limits."""

import asyncio
import json
from types import SimpleNamespace

from app.agents import agent_loop
from app.agents.code_outline import outline_path
from app.rag_engine.ai_client import estimate_tokens

PY = '''import os

LIMIT = 3

class Cart:
    """A shopping cart."""
    def add(self, item: str, qty: int = 1) -> None:
        self.items.append((item, qty))

    def total(self) -> float:
        return 0.0

def helper(x):
    return x
'''


def call(tool, **args):
    function = SimpleNamespace(name=tool, arguments=json.dumps(args))
    return SimpleNamespace(content="", tool_calls=[SimpleNamespace(id=f"id-{tool}", function=function)])


FINAL = SimpleNamespace(content="finished", tool_calls=None)


def run(monkeypatch, root, replies, limit=None):
    replies, seen = iter(replies), []

    async def fake_ai(**kwargs):
        seen.append({**kwargs, "messages": [dict(m) for m in kwargs["messages"]]})
        return SimpleNamespace(choices=[SimpleNamespace(message=next(replies))])

    monkeypatch.setattr(agent_loop, "ai_tool_complete", fake_ai)
    monkeypatch.setattr(agent_loop, "query_relevant_fix", lambda *a, **k: [])
    monkeypatch.setattr(agent_loop, "token_limit", lambda model: limit)

    async def collect():
        return [s async for s in agent_loop.run_agent_loop(instruction="x", context="", file_path="", root_path=str(root))]

    return asyncio.run(asyncio.wait_for(collect(), 30)), seen


def test_python_outline_has_line_numbers_and_owners(tmp_path):
    f = tmp_path / "cart.py"
    f.write_text(PY, encoding="utf-8")
    out = outline_path(str(f))
    assert "5-11: class Cart()  # A shopping cart." in out
    assert "7-8:     def add(self, item: str, qty: int=1) -> None" in out
    assert "13-14: def helper(x)" in out
    assert "3: LIMIT = ..." in out


def test_js_and_markdown_outlines(tmp_path):
    (tmp_path / "app.jsx").write_text("import x from 'y'\nexport default function App() {\n  if (a) {\n  }\n}\nconst Button = () => null\n", encoding="utf-8")
    (tmp_path / "README.md").write_text("# Title\ntext\n## Setup\n", encoding="utf-8")
    js = outline_path(str(tmp_path / "app.jsx"))
    assert "2: export default function App()" in js and "6: const Button = () => null" in js and "if (a)" not in js
    assert "1: # Title" in outline_path(str(tmp_path / "README.md"))


def test_folder_outline_skips_dependencies_and_keeps_the_budget(tmp_path):
    (tmp_path / "node_modules" / "lib").mkdir(parents=True)
    (tmp_path / "node_modules" / "lib" / "index.js").write_text("function hidden() {}\n", encoding="utf-8")
    for i in range(60):
        (tmp_path / f"m{i}.py").write_text(PY, encoding="utf-8")
    out = outline_path(str(tmp_path), max_chars=1500)
    assert "hidden" not in out
    assert len(out) < 1700 and "more files" in out


def test_read_file_reads_a_line_range(tmp_path):
    f = tmp_path / "a.txt"
    f.write_text("\n".join(f"line {i}" for i in range(1, 101)), encoding="utf-8")
    out = agent_loop.execute_read_file({"file_path": str(f), "start_line": 10, "end_line": 12}, str(tmp_path))
    assert "lines 10-12 of 100" in out and "line 12" in out and "line 13" not in out


def test_long_file_is_answered_with_its_outline_on_small_keys(tmp_path):
    f = tmp_path / "big.py"
    f.write_text(PY + "\n".join(f"def f{i}():\n    return {i}\n" for i in range(400)), encoding="utf-8")
    out = agent_loop.execute_read_file({"file_path": str(f)}, str(tmp_path), max_chars=4000, outline_first=True)
    assert "too long to send whole" in out and "class Cart" in out and "def f20()" in out
    assert "outline cut" in out
    assert len(out) < 4000
    # A part that was asked for is read normally
    part = agent_loop.execute_read_file({"file_path": str(f), "start_line": 5, "end_line": 7}, str(tmp_path), 4000, True)
    assert "class Cart" in part and "too long" not in part


def test_compact_tools_are_much_smaller_and_keep_the_schema():
    core = [t for t in agent_loop.AGENT_TOOLS if t["function"]["name"] in agent_loop.CORE_TOOLS]
    small = agent_loop.compact_tools(core)
    assert estimate_tokens(small) < estimate_tokens(core) * 0.85
    for a, b in zip(core, small):
        assert a["function"]["name"] == b["function"]["name"]
        assert a["function"]["parameters"].get("required") == b["function"]["parameters"].get("required")
        assert set(a["function"]["parameters"]["properties"]) == set(b["function"]["parameters"]["properties"])


def test_small_keys_get_compact_core_tools_with_outline(monkeypatch, tmp_path):
    _, seen = run(monkeypatch, tmp_path, [FINAL], limit=12000)
    names = {t["function"]["name"] for t in seen[0]["tools"]}
    assert {"outline", "update_plan", "read_file"} <= names
    assert names <= agent_loop.CORE_TOOLS


def test_the_plan_stays_in_the_instructions(monkeypatch, tmp_path):
    steps, seen = run(monkeypatch, tmp_path, [call("update_plan", steps="[x] make page\n[ ] add styles"), FINAL], limit=12000)
    assert "Plan saved" in next(s["result"] for s in steps if s["type"] == "tool_result")
    assert "[ ] add styles" in seen[1]["messages"][0]["content"]
    assert "[ ] add styles" not in seen[0]["messages"][0]["content"]


def test_outline_tool_stays_inside_the_project(monkeypatch, tmp_path):
    project = tmp_path / "p"
    project.mkdir()
    (tmp_path / "secret.py").write_text("def secret(): pass\n", encoding="utf-8")
    steps, _ = run(monkeypatch, project, [call("outline", path=str(tmp_path / "secret.py")), FINAL], limit=12000)
    result = next(s["result"] for s in steps if s["type"] == "tool_result")
    assert "secret()" not in result and result.startswith("Error")
