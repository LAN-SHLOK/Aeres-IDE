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
