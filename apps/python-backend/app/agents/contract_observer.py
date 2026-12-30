"""Turns recorded function calls into regression tests.

"Record a run" in the IDE runs a Python file with .aeres/record_calls.py, which writes every
call to .aeres/observations.json: {file: {function: [{"args": [...], "output" | "error"}]}}
Values are stored as Python literals, so a test can repeat the call exactly.
"""

import json
import os
from pathlib import Path
from typing import Dict, List

MAX_TESTS = 20


def _key(path: str) -> str:
    return os.path.normcase(os.path.abspath(path))


def load_observations(file_path: str) -> Dict[str, List[dict]]:
    """Recorded calls of one source file: {function: calls}."""
    for folder in Path(os.path.abspath(file_path)).parents:
        store = folder / ".aeres" / "observations.json"
        if store.is_file():
            try:
                data = json.loads(store.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                return {}
            return next((calls for path, calls in data.items() if _key(path) == _key(file_path)), {})
    return {}


def generate_snapshot_tests(file_path: str, function_name: str) -> str:
    """Tests that repeat the recorded calls. Empty when nothing was recorded."""
    calls = load_observations(file_path).get(function_name, [])[:MAX_TESTS]
    if not calls:
        return ""
    lines = [
        f"# Made by Aeres IDE from {len(calls)} recorded calls of {function_name}()",
        "import pytest",
        f"from {Path(file_path).stem} import {function_name}",
    ]
    for number, call in enumerate(calls, 1):
        expression = f"{function_name}({', '.join(call['args'])})"
        lines += ["", "", f"def test_{function_name}_{number}():"]
        if "error" in call:
            lines += [f"    with pytest.raises(Exception) as error:  # {call['error']}", f"        {expression}",
                      f"    assert error.type.__name__ == {call['error']!r}"]
        else:
            lines.append(f"    assert {expression} == {call['output']}")
    return "\n".join(lines) + "\n"
