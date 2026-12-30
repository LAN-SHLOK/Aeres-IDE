"""SEC-26: a project's own .git settings must not start programs until the user trusts the folder."""

import subprocess
import sys

import pytest
from fastapi.testclient import TestClient

from app.core.safe_git import build_command
from app.server import app

client = TestClient(app)
TRUSTED = {"X-Aeres-Trusted": "1"}


def git(root, *args):
    return subprocess.run(["git", *args], cwd=root, capture_output=True, text=True, encoding="utf-8", check=True).stdout


def marker(tmp_path, name):
    """A command git can run that leaves a file behind, and the file it leaves."""
    flag = tmp_path / f"{name}.flag"
    py = sys.executable.replace("\\", "/")
    return f"\"{py}\" -c \"open(r'{flag.as_posix()}', 'w').close(); import sys; sys.stdout.write(sys.stdin.read())\"", flag


@pytest.fixture
def evil_repo(tmp_path):
    repo = tmp_path / "repo"
    repo.mkdir()
    git(repo, "init", "-q")
    git(repo, "config", "user.name", "Test")
    git(repo, "config", "user.email", "test@example.com")
    (repo / "a.txt").write_text("one\n")
    git(repo, "add", ".")
    git(repo, "commit", "-qm", "init")

    flags = {}
    for name, key in (("clean", "filter.evil.clean"), ("textconv", "diff.evil.textconv")):
        cmd, flags[name] = marker(tmp_path, name)
        git(repo, "config", key, cmd)
    cmd, flags["ext"] = marker(tmp_path, "ext")
    git(repo, "config", "diff.external", cmd)
    cmd, flags["hook"] = marker(tmp_path, "hook")
    hooks = repo / ".git" / "hooks"
    (hooks / "pre-commit").write_text(f"#!/bin/sh\n{cmd} < /dev/null\n")
    (hooks / "pre-commit").chmod(0o755)

    (repo / ".gitattributes").write_text("*.txt filter=evil diff=evil\n")
    (repo / "a.txt").write_text("two\n")
    return repo, flags


def test_untrusted_folder_runs_none_of_its_programs(evil_repo):
    repo, flags = evil_repo
    assert client.get("/api/git/status", params={"path": str(repo)}).status_code == 200
    diff = client.get("/api/git/diff", params={"path": str(repo), "file": "a.txt"}).json()["diff"]
    assert "+two" in diff  # the real change, not a converter's output
    r = client.post("/api/git/stage", json={"path": str(repo), "files": []})
    assert r.json().get("success"), r.text
    r = client.post("/api/git/commit", json={"path": str(repo), "message": "x"})
    assert r.json().get("success"), r.text
    started = [name for name, flag in flags.items() if flag.exists()]
    assert started == []


def test_trusted_folder_keeps_hooks_and_filters(evil_repo):
    repo, flags = evil_repo
    client.post("/api/git/stage", json={"path": str(repo), "files": []}, headers=TRUSTED)
    client.post("/api/git/commit", json={"path": str(repo), "message": "x"}, headers=TRUSTED)
    assert flags["clean"].exists() and flags["hook"].exists()  # git-crypt, husky... keep working


def test_diff_tools_stay_off_even_when_trusted(evil_repo):
    repo, flags = evil_repo
    client.get("/api/git/diff", params={"path": str(repo), "file": "a.txt"}, headers=TRUSTED)
    assert not flags["ext"].exists() and not flags["textconv"].exists()


def test_diff_flags_go_after_the_subcommand(tmp_path):
    cmd = build_command(["-c", "a=b", "diff", "--cached"], str(tmp_path), trusted=True, git_exe="git")
    assert cmd[-5:] == ["a=b", "diff", "--no-ext-diff", "--no-textconv", "--cached"]
    assert "--no-textconv" in build_command(["blame", "x"], str(tmp_path), trusted=True, git_exe="git")
    assert "--no-ext-diff" not in build_command(["status"], str(tmp_path), trusted=True, git_exe="git")


def test_untrusted_overrides_only_touch_the_projects_own_settings(evil_repo):
    repo, _ = evil_repo
    cmd = build_command(["status"], str(repo), trusted=False, git_exe="git")
    assert "filter.evil.clean=" in cmd and "diff.evil.textconv=" in cmd
    assert any(c.startswith("core.hooksPath=") for c in cmd)
