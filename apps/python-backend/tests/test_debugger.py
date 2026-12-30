"""A real debugpy session through the WebSocket, using the same messages as the UI."""

import json
import shutil
import subprocess

import pytest
from fastapi.testclient import TestClient

from app.server import app

PYTHON = shutil.which("python")
has_debugpy = PYTHON and subprocess.run([PYTHON, "-c", "import debugpy"], capture_output=True).returncode == 0


@pytest.mark.skipif(not has_debugpy, reason="debugpy is not installed for the python on PATH")
def test_breakpoint_and_continue(tmp_path):
    program = tmp_path / "my program.py"
    program.write_text("x = 41\nx += 1\nprint('value', x)\n")
    with TestClient(app).websocket_connect("/api/debug/dap/ws") as ws:
        seq = 0

        def send(command, **arguments):
            nonlocal seq
            seq += 1
            ws.send_text(json.dumps({"seq": seq, "type": "request", "command": command, "arguments": arguments}))

        def wait(name, kind="event"):
            text = ""
            while True:
                msg = json.loads(ws.receive_text())
                if msg.get("event") == "output":
                    text += msg["body"]["output"]
                if msg["type"] == kind and msg.get("event" if kind == "event" else "command") == name:
                    return msg, text
                assert msg.get("event") != "terminated", text

        ws.send_text(json.dumps({"command": "launch", "file_path": str(program)}))
        wait("dap_connected")
        send("initialize", adapterID="aeres", pathFormat="path", linesStartAt1=True, columnsStartAt1=True)
        wait("initialize", "response")
        send("attach", name="Aeres", type="python", request="attach")
        wait("initialized")
        send("setBreakpoints", source={"path": str(program)}, breakpoints=[{"line": 3}])
        assert wait("setBreakpoints", "response")[0]["body"]["breakpoints"][0]["verified"]
        send("configurationDone")
        stopped, _ = wait("stopped")
        thread = stopped["body"]["threadId"]
        send("stackTrace", threadId=thread)
        frame = wait("stackTrace", "response")[0]["body"]["stackFrames"][0]
        assert frame["line"] == 3
        send("evaluate", expression="x", frameId=frame["id"], context="repl")
        assert wait("evaluate", "response")[0]["body"]["result"] == "42"
        send("continue", threadId=thread)
        assert wait("terminated")


# RUN-29, RUN-30: non-English output, the chosen environment, and input()
def test_chosen_python_unicode_output_and_input(tmp_path):
    import os
    import sys
    program = tmp_path / "ask.py"
    program.write_text("import sys\nname = input()\nprint('héllo ✓ 日本', name)\nprint('PY=' + sys.executable)\n", encoding="utf-8")
    with TestClient(app).websocket_connect("/api/debug/dap/ws") as ws:
        seq = 0

        def send(command, **arguments):
            nonlocal seq
            seq += 1
            ws.send_text(json.dumps({"seq": seq, "type": "request", "command": command, "arguments": arguments}))

        text = ""

        def wait(name, kind="event"):
            nonlocal text
            while True:
                msg = json.loads(ws.receive_text())
                if msg.get("event") == "output":
                    text += msg["body"]["output"]
                if msg["type"] == kind and msg.get("event" if kind == "event" else "command") == name:
                    return msg

        # The backend's own venv Python has debugpy and is not the one on PATH
        ws.send_text(json.dumps({"command": "launch", "file_path": str(program), "python": sys.executable}))
        wait("dap_connected")
        send("initialize", adapterID="aeres", pathFormat="path", linesStartAt1=True, columnsStartAt1=True)
        wait("initialize", "response")
        send("attach", name="Aeres", type="python", request="attach")
        wait("initialized")
        send("configurationDone")
        ws.send_text(json.dumps({"command": "stdin", "text": "Ana"}))
        wait("terminated")
    assert "héllo ✓ 日本 Ana" in text, text
    assert f"PY={sys.executable}".lower() in text.lower(), text
    assert "UnicodeEncodeError" not in text and "EOFError" not in text


@pytest.mark.parametrize("chosen", ["", "C:/Windows/notepad.exe", "does/not/exist/python.exe"])
def test_only_a_real_python_is_used(chosen):
    from app.api.endpoints.dap_ws import choose_python
    assert choose_python(chosen) == (shutil.which("python") or "python")
