import sqlite3

import pytest
from fastapi.testclient import TestClient

from app.server import app

client = TestClient(app)


def test_database_with_unusual_names_and_binary_values(tmp_path):
    file = tmp_path / "a#b %20.db"
    db = sqlite3.connect(file)
    db.execute('CREATE TABLE "odd ""name" (id INTEGER, picture BLOB)')
    db.execute('INSERT INTO "odd ""name" VALUES (1, ?)', (b"\xff\xfe\x00",))
    db.commit()
    db.close()
    tables = client.post("/api/db/info", json={"path": str(file)}).json()["tables"]
    assert tables == [{"name": 'odd "name', "row_count": 1}]
    rows = client.post("/api/db/table", json={"path": str(file), "table": 'odd "name'}).json()["rows"]
    assert rows == [{"id": 1, "picture": "<3 bytes>"}]
    assert [f.name for f in tmp_path.iterdir()] == [file.name]  # no new empty file


@pytest.mark.parametrize("sql", ["DELETE FROM t", "WITH x AS (SELECT 1) DELETE FROM t"])
def test_queries_cannot_change_the_file(tmp_path, sql):
    file = tmp_path / "t.db"
    db = sqlite3.connect(file)
    db.execute("CREATE TABLE t (id)")
    db.execute("INSERT INTO t VALUES (1)")
    db.commit()
    db.close()
    assert client.post("/api/db/query", json={"path": str(file), "table": sql}).status_code == 400
    left = client.post("/api/db/query", json={"path": str(file), "table": "WITH x AS (SELECT * FROM t) SELECT * FROM x"})
    assert left.json()["total"] == 1


def test_a_file_that_is_no_database_is_reported(tmp_path):
    file = tmp_path / "x.db"
    file.write_text("this is only text, and long enough to be read as a header")
    assert client.post("/api/db/info", json={"path": str(file)}).status_code == 400


def _timed_health_during(request, seconds=0.3):
    """How long /api/health takes while `request` runs, both on one event loop like the real server."""
    import asyncio
    import time

    import httpx

    async def run():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as c:
            start = time.monotonic()  # before the slow request runs: a blocked loop shows in the time
            slow = asyncio.create_task(request(c))
            await asyncio.sleep(seconds)
            await c.get("/api/health")
            took = time.monotonic() - start - seconds
            return took, await slow
    return asyncio.run(run())


FOREVER = "WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c) SELECT count(*) FROM c"


def test_a_slow_query_is_stopped_and_does_not_freeze_the_backend(tmp_path, monkeypatch):
    """FEAT-16"""
    from app.api.endpoints import db_viewer
    monkeypatch.setattr(db_viewer, "QUERY_SECONDS", 2)
    file = tmp_path / "t.db"
    sqlite3.connect(file).close()
    took, r = _timed_health_during(lambda c: c.post("/api/db/query", json={"path": str(file), "table": FOREVER}))
    assert took < 1
    # 408 would make the app window resend the query on its own.
    assert r.status_code == 400 and "stopped" in r.json()["detail"]


def test_same_column_names_and_infinite_numbers(tmp_path):
    """FEAT-19"""
    file = tmp_path / "t.db"
    sqlite3.connect(file).close()
    r = client.post("/api/db/query", json={"path": str(file), "table": "SELECT 1 AS id, 2 AS id, 3 AS \"id (2)\", 1e999 AS big, -1e999 AS small"})
    assert r.status_code == 200, r.text
    assert r.json()["columns"] == ["id", "id (2)", "id (2) (2)", "big", "small"]
    assert r.json()["rows"] == [{"id": 1, "id (2)": 2, "id (2) (2)": 3, "big": "Infinity", "small": "-Infinity"}]
