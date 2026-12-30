import subprocess

import pytest
from fastapi.testclient import TestClient

from app.server import app

client = TestClient(app)


@pytest.fixture
def repo(tmp_path):
    git(tmp_path, "init")
    git(tmp_path, "config", "user.name", "Test")
    git(tmp_path, "config", "user.email", "test@example.com")
    yield tmp_path


def git(root, *args):
    return subprocess.run(["git", *args], cwd=root, capture_output=True, text=True, encoding="utf-8", check=True).stdout


def post(root, action, **body):
    r = client.post(f"/api/git/{action}", json={"path": str(root), **body})
    assert r.status_code == 200, r.text
    assert r.json().get("success"), r.text
    return r.json()


def staged(root):
    return git(root, "-c", "core.quotepath=off", "diff", "--cached", "--name-only").split("\n")[:-1]


def test_names_with_spaces_and_first_commit(repo):
    for name in ("my file.txt", "naïve.txt", "[a].txt"):
        (repo / name).write_text("x")
    names = str(client.get("/api/git/status", params={"path": str(repo)}).json())
    assert "my file.txt" in names and "naïve.txt" in names

    post(repo, "stage", files=["my file.txt", "[a].txt"])
    assert staged(repo) == ["[a].txt", "my file.txt"]
    post(repo, "unstage", files=["[a].txt"])
    assert staged(repo) == ["my file.txt"]
    assert (repo / "[a].txt").exists()

    post(repo, "commit", message='say "hi" & more')
    assert git(repo, "log", "--format=%s").strip() == 'say "hi" & more'


def test_amend(repo):
    (repo / "a.txt").write_text("a")
    post(repo, "stage", files=["a.txt"])
    post(repo, "commit", message="first")
    post(repo, "commit", message="better text", amend=True)
    (repo / "b.txt").write_text("b")
    post(repo, "stage", files=["b.txt"])
    post(repo, "commit", message="", amend=True)
    assert git(repo, "log", "--format=%s").split("\n")[:-1] == ["better text"]
    assert git(repo, "ls-files").split() == ["a.txt", "b.txt"]


def test_upload_check_finds_secrets(repo):
    (repo / ".env").write_text("KEY=1")
    (repo / "node_modules").mkdir()
    (repo / "node_modules" / "a.js").write_text("1")
    (repo / "main.py").write_text("1")
    check = client.get("/api/git/upload_check", params={"path": str(repo)}).json()
    assert ".env" in str(check["secrets"]) and "node_modules" in str(check["bulky"])
    post(repo, "add_ignores")
    check = client.get("/api/git/upload_check", params={"path": str(repo)}).json()
    assert check["secrets"] == [] and check["bulky"] == []


@pytest.fixture
def conflict(repo):
    (repo / "a.txt").write_text("base\n")
    (repo / "gone.txt").write_text("base\n")
    git(repo, "add", "-A")
    git(repo, "commit", "-m", "base")
    main = git(repo, "branch", "--show-current").strip()
    git(repo, "checkout", "-b", "other")
    (repo / "a.txt").write_text("incoming\n")
    git(repo, "rm", "-q", "gone.txt")
    git(repo, "commit", "-am", "other")
    git(repo, "checkout", main)
    (repo / "a.txt").write_text("current\n")
    (repo / "gone.txt").write_text("changed\n")
    git(repo, "commit", "-am", "main")
    subprocess.run(["git", "merge", "other"], cwd=repo, capture_output=True)
    return repo


def status(root):
    return client.get("/api/git/status", params={"path": str(root)}).json()


def test_conflicts_are_resolved_and_the_merge_is_finished(conflict):
    before = status(conflict)
    assert before["merging"] and {f["x"] + f["y"] for f in before["files"]} == {"UU", "UD"}
    r = client.post("/api/git/resolve", json={"path": str(conflict), "file": "a.txt", "side": "done"}).json()
    assert not r["success"] and "still has conflicts" in r["error"]
    post(conflict, "resolve", file="a.txt", side="theirs")
    post(conflict, "resolve", file="gone.txt", side="theirs")
    assert (conflict / "a.txt").read_text() == "incoming\n" and not (conflict / "gone.txt").exists()
    post(conflict, "commit", message="merged")
    after = status(conflict)
    assert not after["merging"] and after["files"] == []


def test_merge_can_be_cancelled(conflict):
    post(conflict, "merge_abort")
    assert not status(conflict)["merging"] and (conflict / "a.txt").read_text() == "current\n"


def test_not_a_repository_gives_the_message_of_git(tmp_path):
    r = client.get("/api/git/status", params={"path": str(tmp_path)})
    assert r.status_code == 400 and "not a git repository" in r.json()["detail"]


def test_login_with_special_characters_reaches_git_unchanged(repo):
    """Git's own "credential fill" asks the helper in the same way as push does."""
    from app.api.endpoints.git import _LOGIN_HELPER
    token = """a'b"c$(touch hacked)`x`;\\n%s"""
    import os
    out = subprocess.run(
        ["git", "-c", "credential.helper=", "-c", f"credential.helper={_LOGIN_HELPER}", "credential", "fill"],
        cwd=repo, input="protocol=https\nhost=example.com\n\n", capture_output=True, text=True,
        env={**os.environ, "AERES_GIT_USER": "me", "AERES_GIT_TOKEN": token, "GIT_TERMINAL_PROMPT": "0"},
    ).stdout
    assert f"password={token}" in out.splitlines() and not (repo / "hacked").exists()


def bare(tmp_path, name):
    path = tmp_path / f"{name}.git"
    git(tmp_path, "init", "-q", "--bare", "-b", "main", str(path))
    return path


def test_a_refused_push_stays_refused_and_keeps_its_upstream(tmp_path):
    """GIT-11: the branch follows upstream and is behind. Push must fail, not go to origin."""
    up, origin = bare(tmp_path, "upstream"), bare(tmp_path, "origin")
    other = tmp_path / "other"
    git(tmp_path, "clone", "-q", str(up), str(other))
    for root in (other,):
        git(root, "config", "user.name", "Test")
        git(root, "config", "user.email", "test@example.com")
    (other / "a.txt").write_text("1")
    git(other, "add", ".")
    git(other, "commit", "-qm", "one")
    git(other, "push", "-q", "origin", "HEAD:main")

    repo = tmp_path / "repo"
    git(tmp_path, "clone", "-q", "-o", "upstream", str(up), str(repo))
    git(repo, "config", "user.name", "Test")
    git(repo, "config", "user.email", "test@example.com")
    git(repo, "remote", "add", "origin", str(origin))
    (other / "a.txt").write_text("2")  # upstream moves on
    git(other, "commit", "-qam", "two")
    git(other, "push", "-q", "origin", "HEAD:main")
    (repo / "b.txt").write_text("mine")
    git(repo, "add", ".")
    git(repo, "commit", "-qm", "mine")

    r = client.post("/api/git/push", json={"path": str(repo)}).json()
    assert r["success"] is False
    assert git(repo, "rev-parse", "--abbrev-ref", "@{u}").strip() == "upstream/main"
    assert git(origin, "branch", "--list").strip() == ""  # nothing went to origin


def test_first_push_sets_the_upstream(tmp_path, repo):
    origin = bare(tmp_path, "origin")
    git(repo, "remote", "add", "origin", str(origin))
    (repo / "a.txt").write_text("1")
    git(repo, "add", ".")
    git(repo, "commit", "-qm", "one")
    post(repo, "push")
    branch = git(repo, "branch", "--show-current").strip()
    assert git(repo, "rev-parse", "--abbrev-ref", "@{u}").strip() == f"origin/{branch}"


def test_first_push_uses_the_only_remote_when_there_is_no_origin(tmp_path, repo):
    gh = bare(tmp_path, "gh")
    git(repo, "remote", "add", "gh", str(gh))
    (repo / "a.txt").write_text("1")
    git(repo, "add", ".")
    git(repo, "commit", "-qm", "one")
    post(repo, "push")
    assert git(repo, "rev-parse", "--abbrev-ref", "@{u}").strip().startswith("gh/")


def test_push_without_a_remote_says_so(repo):
    (repo / "a.txt").write_text("1")
    git(repo, "add", ".")
    git(repo, "commit", "-qm", "one")
    r = client.post("/api/git/push", json={"path": str(repo)}).json()
    assert r == {"success": False, "error": "NO_REMOTE"}


def test_a_pipe_in_a_commit_message_stays_in_the_message(repo):
    """GIT-15"""
    (repo / "a.txt").write_text("1")
    git(repo, "add", ".")
    git(repo, "commit", "-qm", "fix: a | b | c")
    log = client.get("/api/git/log", params={"path": str(repo)}).json()["log"]
    assert log[0]["message"] == "fix: a | b | c"
    assert log[0]["author"] == "Test"
