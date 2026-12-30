"""The local code database."""

import threading

from app.rag_engine import vector_db


def test_two_tasks_can_start_a_new_database_together(monkeypatch, tmp_path):
    monkeypatch.setattr(vector_db.settings, "CHROMA_DB_PATH", str(tmp_path / "db"))
    for name in ("_client", "_collection", "_catalyst_collection"):
        monkeypatch.setattr(vector_db, name, None)
    opened, started = [], []
    real = vector_db._open_database
    monkeypatch.setattr(vector_db, "_open_database", lambda: started.append(1) or real())
    ready = threading.Barrier(6)

    def use(get):
        ready.wait()
        opened.append(get().name)

    threads = [threading.Thread(target=use, args=(get,)) for get in (vector_db.get_collection, vector_db.get_catalyst_collection) * 3]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert sorted(opened) == ["catalyst_nodes"] * 3 + ["migration_docs"] * 3
    assert len(started) == 1
