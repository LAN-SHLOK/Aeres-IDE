"""The agent with a fake AI: nothing may change without the user's approval."""

import asyncio
import json
from types import SimpleNamespace

import pytest

from app.agents import agent_loop
from app.agents.agent_tools import answer_request, check_public_url
from app.agents.project_context import find_project_context


def call(tool, **args):
    function = SimpleNamespace(name=tool, arguments=json.dumps(args))
    return SimpleNamespace(content="", tool_calls=[SimpleNamespace(id=f"id-{tool}", function=function)])


def run(monkeypatch, root, replies, answer=None):
    """Run the agent with scripted AI replies. `answer` is the user's (approved, text)."""
    replies = iter(replies)

    async def fake_ai(**kwargs):
        reply = next(replies)
        if isinstance(reply, Exception):
            raise reply
        return SimpleNamespace(choices=[SimpleNamespace(message=reply)])

    monkeypatch.setattr(agent_loop, "ai_tool_complete", fake_ai)
    monkeypatch.setattr(agent_loop, "query_relevant_fix", lambda *a, **k: [])

    async def collect():
        steps = []
        async for step in agent_loop.run_agent_loop(instruction="x", context="", file_path="", root_path=str(root)):
            steps.append(step)
            if step["type"] == "needs_confirm":
                assert answer_request(step["id"], *answer)
        return steps

    return asyncio.run(asyncio.wait_for(collect(), 30))


FINAL = SimpleNamespace(content="finished", tool_calls=None)


def result_of(steps):
    return next(s["result"] for s in steps if s["type"] == "tool_result")


def test_rejected_command_does_not_run(monkeypatch, tmp_path):
    steps = run(monkeypatch, tmp_path, [call("run_command", command="echo hi> made.txt"), FINAL], (False, ""))
    assert result_of(steps).startswith("Not done")
    assert not (tmp_path / "made.txt").exists()
    assert [s["type"] for s in steps[-2:]] == ["message", "done"]


def test_approved_command_runs_in_project(monkeypatch, tmp_path):
    steps = run(monkeypatch, tmp_path, [call("run_command", command="echo hi> made.txt"), FINAL], (True, ""))
    assert "[Exit code: 0]" in result_of(steps)
    assert (tmp_path / "made.txt").exists()


def test_user_answer_reaches_the_ai(monkeypatch, tmp_path):
    steps = run(monkeypatch, tmp_path, [call("ask_user", question="Which?"), FINAL], (True, "the blue one"))
    assert "the blue one" in result_of(steps)


@pytest.mark.parametrize("tool", ["read_file", "write_file"])
def test_files_outside_the_project_are_refused(monkeypatch, tmp_path, tool):
    root = tmp_path / "project"
    root.mkdir()
    (tmp_path / "private.txt").write_text("private data")
    steps = run(monkeypatch, root, [call(tool, file_path="../private.txt", content="x"), FINAL])
    assert "Not allowed" in result_of(steps)
    assert not any(s["type"] == "needs_confirm" for s in steps)


def test_ai_error_still_ends_the_run(monkeypatch, tmp_path):
    steps = run(monkeypatch, tmp_path, [RuntimeError("no internet")])
    assert [s["type"] for s in steps[-2:]] == ["error", "done"]


@pytest.mark.parametrize("url", ["http://127.0.0.1:8000/", "http://192.168.1.1/", "file:///C:/x", "http://169.254.169.254/"])
def test_local_addresses_are_refused(url):
    with pytest.raises(ValueError):
        check_public_url(url)


def test_project_search_finds_the_right_file(tmp_path):
    (tmp_path / "billing.py").write_text("def calculate_invoice_total():\n    return 1\n")
    (tmp_path / "other.py").write_text("print('hello')\n")
    (tmp_path / "node_modules").mkdir()
    (tmp_path / "node_modules" / "lib.js").write_text("calculate_invoice_total")
    found = find_project_context("How does calculate_invoice_total work?", str(tmp_path))
    assert "billing.py" in found and "other.py" not in found and "node_modules" not in found


# AI-28: a program left running in the background must not make the agent wait forever.
STARTER = """
import subprocess, sys, pathlib
child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(20)"], stdout=sys.stdout, stderr=sys.stderr)
pathlib.Path(sys.argv[1]).write_text(str(child.pid))
print("server started")
"""


def _stop(pid_file):
    import os, signal, subprocess
    if pid_file.exists():
        pid = int(pid_file.read_text())
        if os.name == "nt":
            subprocess.run(["taskkill", "/F", "/PID", str(pid)], capture_output=True)
        else:
            try:
                os.kill(pid, signal.SIGKILL)
            except ProcessLookupError:
                pass


def test_a_background_program_does_not_make_the_agent_hang(tmp_path):
    import sys, time
    from app.agents.agent_tools import run_command
    (tmp_path / "starter.py").write_text(STARTER)
    pid_file = tmp_path / "pid.txt"
    started = time.monotonic()
    try:
        out = asyncio.run(asyncio.wait_for(
            run_command(f'"{sys.executable}" starter.py pid.txt', str(tmp_path)), 15))
    finally:
        _stop(pid_file)
    assert time.monotonic() - started < 8
    assert "server started" in out and "[Exit code: 0]" in out
    assert "still running in the background" in out


def test_a_command_that_runs_too_long_is_stopped(tmp_path, monkeypatch):
    import sys
    from app.agents import agent_tools
    monkeypatch.setattr(agent_tools, "COMMAND_TIMEOUT", 1)
    out = asyncio.run(asyncio.wait_for(agent_tools.run_command(
        f'"{sys.executable}" -c "import time; print(1, flush=True); time.sleep(30)"', str(tmp_path)), 15))
    assert "stopped after 1 seconds" in out and "1" in out


def test_long_output_keeps_its_end(tmp_path):
    import sys
    from app.agents.agent_tools import run_command
    out = asyncio.run(run_command(
        f'"{sys.executable}" -c "print(\'x\' * 100000); print(\'THE END\')"', str(tmp_path)))
    assert "THE END" in out and len(out) < 4000


# AI-34: text in any kind of text file is found; binary files are left out.
@pytest.mark.parametrize("name", ["App.vue", "Card.svelte", "theme.scss", "util.h", "index.mjs", "Dockerfile", "page.astro"])
def test_search_reads_every_text_file(tmp_path, name):
    (tmp_path / name).write_text("const needle_value = 1\n")
    assert name in agent_loop.execute_search_code({"query": "needle_value"}, str(tmp_path))


def test_search_leaves_out_binary_files(tmp_path):
    (tmp_path / "blob.dat").write_bytes(b"needle_value\0\0\0")
    assert agent_loop.execute_search_code({"query": "needle_value"}, str(tmp_path)).startswith("No matches")


# C5: gpt-oss writes tool names with a namespace, such as repo_browser.list_directory.
@pytest.mark.parametrize("name", ["repo_browser.list_directory", "functions.list_directory"])
def test_tool_names_with_a_namespace_are_understood(monkeypatch, tmp_path, name):
    (tmp_path / "hello.txt").write_text("hi")
    reply = call("list_directory", path=".")
    reply.tool_calls[0].function.name = name
    steps = run(monkeypatch, tmp_path, [reply, FINAL])
    assert "hello.txt" in result_of(steps)
    assert agent_loop.known_tool_name("repo_browser.not_a_tool") == "repo_browser.not_a_tool"
