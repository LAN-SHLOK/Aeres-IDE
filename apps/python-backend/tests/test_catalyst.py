"""Catalyst: importing a GitHub repository and searching it."""

import asyncio
import io
import time
import zipfile

import httpx
import pytest
from fastapi.testclient import TestClient

from app.api.endpoints import catalyst
from app.api.endpoints.catalyst import catalyst_name, parse_github_url
from app.rag_engine import vector_db
from app.server import app

client = TestClient(app)


@pytest.mark.parametrize("url", [
    "https://github.com/o/r", "https://github.com/o/r#readme", "github.com/o/r?tab=readme-ov-file",
    "https://www.github.com/o/r.git", "https://github.com/o/r/tree/main/src", "https://github.com/o/r/",
])
def test_github_links(url):
    """AI-40"""
    assert parse_github_url(url) == ("o", "r")


@pytest.mark.parametrize("url", ["https://example.com/o/r", "https://github.com/o", "https://github.com/"])
def test_not_a_repository(url):
    assert parse_github_url(url) is None


def test_same_name_from_two_owners_stays_apart():
    """DATA-21"""
    assert catalyst_name("a", "utils") != catalyst_name("b", "utils")
    long = catalyst_name("o" * 39, "r" * 100)  # longest names GitHub allows
    assert len(long) <= 121 and long.startswith("r")


def repo_zip(files: dict) -> bytes:
    data = io.BytesIO()
    with zipfile.ZipFile(data, "w") as z:
        for name, text in files.items():
            z.writestr(f"o-r-abc123/{name}", text)
    return data.getvalue()


@pytest.fixture
def data_dir(tmp_path, monkeypatch):
    monkeypatch.setattr(catalyst, "user_data_dir", str(tmp_path))
    stored = []
    monkeypatch.setattr(catalyst, "store_catalyst_nodes", lambda nodes, name: stored.append((name, len(nodes))))
    return tmp_path, stored


def test_a_broken_download_keeps_the_previous_import(data_dir, monkeypatch):
    """DATA-21"""
    root, stored = data_dir
    async def good(owner, repo): return repo_zip({"main.go": "package main\nfunc main() {}\n"})
    async def broken(owner, repo): return b"not a zip"
    monkeypatch.setattr(catalyst, "_download_zip", good)
    r = client.post("/api/catalyst/ingest-repo", json={"github_url": "https://github.com/o/r"})
    assert r.status_code == 200, r.text
    assert r.json()["repo_name"] == "o__r"
    monkeypatch.setattr(catalyst, "_download_zip", broken)
    r = client.post("/api/catalyst/ingest-repo", json={"github_url": "https://github.com/o/r"})
    assert r.status_code == 500 and "kept" in r.json()["detail"]
    assert (root / "catalyst_repos" / "o__r" / "main.go").exists()
    assert [p.name for p in (root / "catalyst_repos").iterdir() if p.name.startswith(".")] == []  # no leftovers


def test_the_backend_keeps_answering_during_an_import(data_dir, monkeypatch):
    """AI-33"""
    async def download(owner, repo): return repo_zip({"a.py": "def f():\n    pass\n"})
    monkeypatch.setattr(catalyst, "_download_zip", download)
    monkeypatch.setattr(catalyst, "store_catalyst_nodes", lambda nodes, name: time.sleep(2))  # slow embeddings

    async def run():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as c:
            start = time.monotonic()  # before the import runs: a blocked loop shows in the time
            slow = asyncio.create_task(c.post("/api/catalyst/ingest-repo", json={"github_url": "github.com/o/r"}))
            await asyncio.sleep(0.5)
            await c.get("/api/health")
            took = time.monotonic() - start - 0.5
            assert (await slow).status_code == 200
            return took
    assert asyncio.run(run()) < 1


@pytest.fixture
def chroma(tmp_path, monkeypatch):
    monkeypatch.setattr(vector_db.settings, "CHROMA_DB_PATH", str(tmp_path / "db"))
    for name in ("_client", "_collection", "_catalyst_collection"):
        monkeypatch.setattr(vector_db, name, None)
    seen = []

    def fake_embeddings(texts):
        seen.extend(texts)
        return [[float(len(t) % 7), 1.0, 0.5] for t in texts]
    monkeypatch.setattr(vector_db, "generate_embeddings", fake_embeddings)
    return seen


def node(i, code="", name=None):
    return {"name": name or f"chunk_{i}", "type": "chunk", "file_path": f"f{i % 50}.go", "docstring": "", "code": code}


def test_code_is_part_of_what_is_searched(chroma):
    """AI-31: Go, Rust and Markdown pieces have no docstring; their text must be indexed."""
    vector_db.store_catalyst_nodes([node(0, "func HandleLogin(w http.ResponseWriter) {}")], "o__r")
    assert "func HandleLogin" in chroma[0]


def test_large_imports_are_stored_in_parts(chroma):
    """AI-32: 6000 pieces are more than Chroma takes in one call."""
    vector_db.store_catalyst_nodes([node(0)], "o__r")
    vector_db.store_catalyst_nodes([node(i) for i in range(6000)], "o__r")
    col = vector_db.get_catalyst_collection()
    assert len(col.get(where={"repo": "o__r"}, include=[])["ids"]) == 6000
    vector_db.store_catalyst_nodes([node(i) for i in range(10)], "o__r")  # files deleted upstream
    assert len(col.get(where={"repo": "o__r"}, include=[])["ids"]) == 10


def test_a_failed_import_keeps_the_previous_index(chroma, monkeypatch):
    vector_db.store_catalyst_nodes([node(i) for i in range(5)], "o__r")
    def no_embeddings(texts): raise RuntimeError("model missing")
    monkeypatch.setattr(vector_db, "generate_embeddings", no_embeddings)
    with pytest.raises(RuntimeError):
        vector_db.store_catalyst_nodes([node(i) for i in range(3)], "o__r")
    col = vector_db.get_catalyst_collection()
    assert len(col.get(where={"repo": "o__r"}, include=[])["ids"]) == 5


# C1: a plain question must not be turned into a made-up bug fix.
@pytest.fixture
def ai_calls(data_dir, monkeypatch):
    from app.rag_engine import ai_gateway
    calls = []

    async def complete(system, user, **kw):
        calls.append((system, user))
        return "ok"

    async def stream(system, user, **kw):
        calls.append((system, user))
        yield "ok"

    monkeypatch.setattr(ai_gateway, "ai_complete", complete)
    monkeypatch.setattr(ai_gateway, "stream_chat", stream)
    monkeypatch.setattr(vector_db, "query_catalyst_nodes",
                        lambda q, name, n: [{"file_path": "src/a.py", "name": "f", "type": "function", "code_snippet": "def f(): pass"}])
    return calls


@pytest.mark.parametrize("endpoint", ["/api/catalyst/query-issue", "/api/catalyst/query-issue-stream"])
def test_questions_are_answered_not_turned_into_fixes(ai_calls, endpoint):
    r = client.post(endpoint, json={"repo_name": "o__r", "issue_text": "traverse this"})
    assert r.status_code == 200
    system, user = ai_calls[-1]
    assert "implement a fix" not in system
    assert "Do not propose changes" in system
    assert "Never invent bugs" in system
    assert "[DEVELOPER REQUEST]:\ntraverse this" in user and "src/a.py" in user


def test_the_diagram_only_draws_what_the_code_shows(ai_calls):
    r = client.post("/api/catalyst/diagram-blueprint", json={"repo_name": "o__r", "issue_text": "map it"})
    assert r.status_code == 200
    assert "Never Invent" in ai_calls[-1][0]