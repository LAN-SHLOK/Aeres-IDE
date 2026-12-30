"""Catalyst gets an outline of the files it found and the project's test style."""

import os

from fastapi.testclient import TestClient

from app.api.endpoints import catalyst
from app.rag_engine import vector_db
from app.rag_engine.catalyst_context import (
    file_outlines, find_test_files, js_outline, project_test_style, python_outline,
)
from app.server import app

TIMED = '''
class Signer:
    def unsign(self, signed_value: str | bytes) -> bytes:
        """Unsign the given string."""

class TimestampSigner(Signer):
    """Works like the regular Signer but also records the time."""
    def unsign(self, signed_value, max_age=None, return_timestamp=False):
        """Returns the value and, with return_timestamp, a datetime."""
    def validate(self, signed_value, max_age=None) -> bool:
        pass

class TimedSerializer:
    def loads(self, s, max_age=None, return_timestamp=False, salt=None):
        pass
'''

TEST_TIMED = '''from datetime import timedelta
from freezegun import freeze_time
import pytest
from itsdangerous.timed import TimestampSigner

class TestTimestampSigner:
    def test_max_age(self, signer):
        with freeze_time("2011-06-24"):
            pass
'''


def make_repo(root):
    os.makedirs(root / "src" / "pkg")
    os.makedirs(root / "tests")
    (root / "src" / "pkg" / "timed.py").write_text(TIMED, encoding="utf-8")
    (root / "tests" / "test_timed.py").write_text(TEST_TIMED, encoding="utf-8")
    return str(root)


def test_outline_shows_which_class_owns_which_method():
    out = python_outline(TIMED)
    assert "class TimestampSigner(Signer):" in out
    assert "def unsign(self, signed_value, max_age=None, return_timestamp=False):" in out
    assert "a datetime" in out  # the return type comes from the docstring
    # loads is listed under TimedSerializer, after the TimestampSigner methods
    assert out.index("class TimedSerializer") < out.index("def loads")


def test_outline_of_broken_python_is_empty():
    assert python_outline("def (:") == ""


def test_js_outline():
    out = js_outline("export function add(a, b) {\n  return a + b\n}\nclass Box extends Base {\n  open(x) {\n  }\n}\n")
    assert "export function add(a, b)" in out and "class Box extends Base" in out and "open(x)" in out


def test_matching_tests_and_their_style_are_found(tmp_path):
    repo = make_repo(tmp_path)
    assert find_test_files(repo, ["src/pkg/timed.py"]) == ["tests/test_timed.py"]
    style = project_test_style(repo, ["src/pkg/timed.py"])
    assert "freezegun" in style and "not time.sleep" in style
    assert "from freezegun import freeze_time" in style


def test_paths_outside_the_repository_are_ignored(tmp_path):
    repo = make_repo(tmp_path / "repo")
    (tmp_path / "secret.py").write_text("def secret(): pass", encoding="utf-8")
    assert "secret" not in file_outlines(repo, ["../secret.py"])


def test_outlines_are_cut_to_the_budget(tmp_path):
    repo = make_repo(tmp_path)
    assert len(file_outlines(repo, ["src/pkg/timed.py"], max_chars=300)) <= 330


def test_catalyst_prompt_carries_outline_tests_and_rules(tmp_path, monkeypatch):
    from app.rag_engine import ai_gateway
    monkeypatch.setattr(catalyst, "user_data_dir", str(tmp_path))
    make_repo(tmp_path / "catalyst_repos" / "o__r")
    calls = []

    async def complete(system, user, **kw):
        calls.append((system, user))
        return "ok"

    monkeypatch.setattr(ai_gateway, "ai_complete", complete)
    monkeypatch.setattr(vector_db, "query_catalyst_nodes",
                        lambda q, name, n: [{"file_path": "src/pkg/timed.py", "name": "unsign", "type": "method", "code_snippet": "..."}])
    r = TestClient(app).post("/api/catalyst/query-issue", json={"repo_name": "o__r", "issue_text": "refresh expired tokens"})
    assert r.status_code == 200
    system, user = calls[-1]
    assert "[OUTLINE]:" in user and "class TimestampSigner(Signer):" in user
    assert "[EXISTING TEST STYLE]:" in user and "freezegun" in user
    for rule in ("One return type", "time.sleep", "grace", "__all__", "No tables"):
        assert rule.lower() in system.lower(), rule
