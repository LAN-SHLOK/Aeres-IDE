"""FEAT-18: loading an extension from the folder that is open."""

import json

from fastapi.testclient import TestClient

from app.server import app

client = TestClient(app)


def test_loading_from_the_open_folder_does_not_copy_it_into_itself(tmp_path):
    (tmp_path / "manifest.json").write_text(json.dumps({"id": "my-ext", "name": "Mine"}))
    (tmp_path / "main.js").write_text("// code")
    body = {"sourcePath": str(tmp_path), "rootPath": str(tmp_path)}
    for _ in range(2):  # the second time, an installed copy is already inside the folder
        r = client.post("/api/extensions/load_local", json=body)
        assert r.status_code == 200, r.text
    installed = tmp_path / "extensions" / "my-ext"
    assert (installed / "main.js").exists()
    assert not (installed / "extensions").exists()
    assert sum(1 for _ in tmp_path.rglob("manifest.json")) == 2  # the source and one copy
