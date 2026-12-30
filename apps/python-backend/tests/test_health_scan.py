"""SEC-25: Health Scan never sends a .env file's content to the AI, and knows when Git ignores it."""

import asyncio
import subprocess

import pytest

from app.agents import health_agent
from app.agents.health_agent import is_env_example, is_env_file, is_gitignored, scan_workspace_health

SECRET = "sk-live-0123456789abcdef"


def git(root, *args):
    subprocess.run(["git", *args], cwd=root, capture_output=True, check=True)


@pytest.fixture
def captured(monkeypatch):
    prompts = []

    async def fake_ai(system, user, **kwargs):
        prompts.append(system + user)
        return '{"health_score": 90, "issues": []}'

    monkeypatch.setattr(health_agent, "ai_complete", fake_ai)
    return prompts


def project(tmp_path, gitignore=None):
    (tmp_path / "server.py").write_text("import os\nKEY = os.environ['KEY']\n")
    (tmp_path / ".env").write_text(f"KEY={SECRET}\n")
    (tmp_path / ".env.example").write_text("KEY=\n")
    if gitignore is not None:
        (tmp_path / ".gitignore").write_text(gitignore)
    return tmp_path


def test_env_content_never_reaches_the_ai_and_unignored_env_is_critical(tmp_path, captured):
    git(project(tmp_path), "init", "-q")
    result = asyncio.run(scan_workspace_health(str(tmp_path)))
    assert captured and all(SECRET not in p for p in captured)
    critical = [i for i in result["issues"] if i["severity"] == "critical"]
    assert [i["file"] for i in critical] == [".env"]
    assert result["health_score"] <= 50


def test_leading_slash_in_gitignore_counts(tmp_path, captured):
    git(project(tmp_path, "/.env\n"), "init", "-q")
    result = asyncio.run(scan_workspace_health(str(tmp_path)))
    assert all(SECRET not in p for p in captured)
    assert not [i for i in result["issues"] if i["file"] == ".env"]


def test_committed_env_is_not_ignored_even_if_listed(tmp_path):
    project(tmp_path)
    git(tmp_path, "init", "-q")
    git(tmp_path, "add", "-f", ".env")
    (tmp_path / ".gitignore").write_text(".env\n")
    assert is_gitignored(str(tmp_path), ".env") is False


@pytest.mark.parametrize("rules, rel, expected", [
    ("/.env\n", ".env", True),
    ("/.env\n", "sub/.env", False),
    (".env\n", "sub/.env", True),
    ("config/\n", "config/.env", True),
    (".env*\n!.env.local\n", ".env.local", False),
    ("", ".env", False),
])
def test_gitignore_without_a_repository(tmp_path, rules, rel, expected):
    (tmp_path / ".gitignore").write_text(rules)
    assert is_gitignored(str(tmp_path), rel) is expected


def test_env_names():
    assert is_env_file(".env") and is_env_file(".env.local") and is_env_file("prod.env")
    assert not is_env_file("environment.py")
    assert is_env_example(".env.example") and is_env_example(".env.template") and not is_env_example(".env.local")


def test_repositories_inside_the_open_folder(tmp_path):
    """The open folder is not a repository, but the projects in it are (seen in manual test 1)."""
    ignored = tmp_path / "a"
    ignored.mkdir()
    git(ignored, "init", "-q")
    (ignored / ".gitignore").write_text("/.env\n")
    (ignored / ".env").write_text("K=1\n")
    plain = tmp_path / "b"
    plain.mkdir()
    git(plain, "init", "-q")
    (plain / ".env").write_text("K=1\n")
    assert is_gitignored(str(tmp_path), "a/.env") is True
    assert is_gitignored(str(tmp_path), "b/.env") is False
