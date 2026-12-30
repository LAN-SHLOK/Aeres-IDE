"""Recording a run and making tests from it; and the import map."""

import re
import subprocess
import sys
from pathlib import Path

from app.agents.contract_observer import generate_snapshot_tests, load_observations
from app.agents.import_graph import build_import_graph

RECORDER_JS = Path(__file__).parents[2] / "desktop-client" / "src" / "utils" / "contractRecorder.js"

PROGRAM = '''
import random, sys

def add(a, b):
    return a + b

def divide(a, b):
    return a / b

def safe(a):
    try:
        return divide(a, 0)
    except ZeroDivisionError:
        return None

def dice():
    return random.random()

def many(*values):
    return len(values)

def change(items):
    items.append(1)
    return items

if __name__ == "__main__":
    print("args", sys.argv[1:])
    add(1, 2); add("a", "b"); add([1], [2])
    safe(3); dice(); dice(); many(1, 2); change([5])
'''


def test_recorded_calls_become_passing_tests(tmp_path):
    recorder = re.search(r"const RECORDER = `(.*?)`", RECORDER_JS.read_text(encoding="utf-8"), re.DOTALL).group(1).strip()
    (tmp_path / ".aeres").mkdir()
    (tmp_path / ".aeres" / "record_calls.py").write_text(recorder, encoding="utf-8")
    program = tmp_path / "calc.py"
    program.write_text(PROGRAM)
    run = subprocess.run([sys.executable, ".aeres/record_calls.py", str(program), "x"], cwd=tmp_path, capture_output=True, text=True)
    assert run.returncode == 0, run.stderr
    assert "args ['x']" in run.stdout

    calls = load_observations(str(program))
    assert len(calls["add"]) == 3
    assert calls["divide"] == [{"args": ["3", "0"], "error": "ZeroDivisionError"}]
    assert calls["change"] == [{"args": ["[5]"], "output": "[5, 1]"}]
    assert not calls.get("dice") and "many" not in calls

    for name in ("add", "divide", "change"):
        (tmp_path / f"test_{name}.py").write_text(generate_snapshot_tests(str(program), name))
    # -B: no .pyc files. "a + b" -> "b + a" keeps the size, and in the same second Python would reuse the old one
    test = [sys.executable, "-B", "-m", "pytest", "-q", "-p", "no:cacheprovider"]
    passed = subprocess.run(test, cwd=tmp_path, capture_output=True, text=True)
    assert "5 passed" in passed.stdout, passed.stdout
    # The tests must notice when the code changes
    program.write_text(PROGRAM.replace("a + b", "b + a"))
    assert subprocess.run(test, cwd=tmp_path, capture_output=True).returncode == 1


def test_no_recording_means_no_test(tmp_path):
    assert generate_snapshot_tests(str(tmp_path / "x.py"), "f") == ""


def test_import_graph(tmp_path):
    files = {
        "app/__init__.py": "", "app/core/__init__.py": "", "app/core/config.py": "import os",
        "app/main.py": "from app.core import config\nfrom .helper import x\nimport json",
        "app/helper.py": "from app.core.config import (\n  A,\n  B\n)",
        "web/src/App.jsx": "import Menu from './Menu'\nimport './app.css'\nimport React from 'react'",
        "web/src/Menu/index.jsx": "const x = await import('../util.js')", "web/src/util.js": "", "web/src/app.css": "",
        "node_modules/x.js": "import './y'",
    }
    for name, text in files.items():
        (tmp_path / name).parent.mkdir(parents=True, exist_ok=True)
        (tmp_path / name).write_text(text)
    assert build_import_graph(str(tmp_path))["edges"] == [
        ["app/helper.py", "app/core/config.py"], ["app/main.py", "app/core/config.py"], ["app/main.py", "app/helper.py"],
        ["web/src/App.jsx", "web/src/Menu/index.jsx"], ["web/src/App.jsx", "web/src/app.css"],
        ["web/src/Menu/index.jsx", "web/src/util.js"],
    ]
