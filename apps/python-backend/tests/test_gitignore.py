"""Smart .gitignore: project type detection, rule matching and append-only writes."""
import subprocess

import pytest
from fastapi.testclient import TestClient

from app.api.endpoints.git import _norm_rule, _project_types
from app.server import app

client = TestClient(app)


def git(root, *args):
    return subprocess.run(["git", *args], cwd=root, capture_output=True, text=True, encoding="utf-8", check=True).stdout


@pytest.fixture
def repo(tmp_path):
    git(tmp_path, "init")
    git(tmp_path, "config", "user.name", "Test")
    git(tmp_path, "config", "user.email", "test@example.com")
    yield tmp_path


def suggest(root):
    r = client.get("/api/git/upload_check", params={"path": str(root)})
    assert r.status_code == 200, r.text
    return r.json()


def rules(root):
    return [s["rule"] for s in suggest(root)["suggestions"]]


def add(root):
    r = client.post("/api/git/add_ignores", json={"path": str(root)})
    assert r.status_code == 200 and r.json()["success"], r.text
    return r.json()["added"]


@pytest.mark.parametrize("files, expected", [
    (["package.json"], ["node"]),
    (["requirements.txt"], ["python"]),
    (["app.py"], ["python"]),
    (["Cargo.toml"], ["rust"]),
    (["pom.xml"], ["maven"]),
    (["build.gradle.kts"], ["gradle"]),
    (["App.csproj"], ["dotnet"]),
    (["go.mod"], ["go"]),
    (["package.json", "pyproject.toml"], ["node", "python"]),
    (["README.md"], []),
])
def test_project_types(tmp_path, files, expected):
    for f in files:
        (tmp_path / f).write_text("")
    assert _project_types(str(tmp_path)) == expected


def test_rules_written_differently_are_the_same():
    for same in ("node_modules", "node_modules/", "/node_modules", "/node_modules/", "**/node_modules/", " node_modules "):
        assert _norm_rule(same) == "node_modules"
    assert _norm_rule("!.env.example") == _norm_rule("! /.env.example")
    assert _norm_rule("!.env.example") != _norm_rule(".env.example")


def test_node_project_rules_and_reasons(repo):
    (repo / "package.json").write_text('{"dependencies": {"next": "15"}}')
    check = suggest(repo)
    assert check["types"] == ["node"]
    by_rule = {s["rule"]: s["reason"] for s in check["suggestions"]}
    assert by_rule["node_modules/"] == "generated" and by_rule[".next/"] == "generated"
    assert by_rule[".env"] == "secret" and by_rule["*.pem"] == "secret"
    assert by_rule[".DS_Store"] == "OS" and by_rule["Thumbs.db"] == "OS"
    assert by_rule[".vscode/"] == "editor" and by_rule[".idea/"] == "editor"
    assert "dist/" in by_rule and "build/" in by_rule
    assert "venv/" not in by_rule and "target/" not in by_rule and "bin/" not in by_rule


def test_no_build_rules_for_projects_without_a_type(repo):
    (repo / "notes.txt").write_text("hi")
    got = rules(repo)
    assert ".env" in got  # secrets always
    assert "dist/" not in got and "build/" not in got and "node_modules/" not in got


def test_committed_folders_are_not_ignored(repo):
    (repo / "package.json").write_text("{}")
    for folder in ("dist", ".vscode"):
        (repo / folder).mkdir()
        (repo / folder / "keep.txt").write_text("1")
    git(repo, "add", "-A")
    git(repo, "commit", "-m", "base")
    got = rules(repo)
    assert "dist/" not in got and ".vscode/" not in got
    assert "build/" in got and ".idea/" in got


def test_other_project_types(repo):
    for f in ("Cargo.toml", "App.csproj", "go.mod", "build.gradle"):
        (repo / f).write_text("")
    got = rules(repo)
    for rule in ("target/", "bin/", "obj/", "*.test", ".gradle/", "*.class", "build/"):
        assert rule in got, rule


def test_existing_rules_written_another_way_are_not_added_again(repo):
    (repo / "package.json").write_text("{}")
    (repo / ".gitignore").write_text("# mine\n/node_modules\n**/.env\n.DS_Store/\n")
    got = rules(repo)
    assert "node_modules/" not in got and ".env" not in got and ".DS_Store" not in got
    assert ".env.*" in got


def test_add_only_appends_and_second_time_adds_nothing(repo):
    (repo / "requirements.txt").write_text("")
    original = "# keep me\nsecret.txt\n!important.log"  # no newline at the end
    (repo / ".gitignore").write_text(original)
    added = add(repo)
    assert "venv/" in added and "__pycache__/" in added and ".env" in added
    text = (repo / ".gitignore").read_text()
    assert text.startswith(original + "\n")
    assert text.splitlines().count("venv/") == 1
    assert add(repo) == []
    assert (repo / ".gitignore").read_text() == text
    assert suggest(repo)["suggestions"] == []


def test_installed_extensions_folder_is_suggested_only_when_not_committed(repo):
    ext = repo / "extensions" / "docker"
    ext.mkdir(parents=True)
    (ext / "manifest.json").write_text("{}")
    by_rule = {s["rule"]: s["reason"] for s in suggest(repo)["suggestions"]}
    assert by_rule.get("extensions/") == "editor"
    git(repo, "add", "-A")
    git(repo, "commit", "-m", "share extensions")
    assert "extensions/" not in rules(repo)
