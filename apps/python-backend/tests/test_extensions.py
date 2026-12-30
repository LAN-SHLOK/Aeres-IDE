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


def test_installed_list_has_names_from_the_manifest(tmp_path):
    from app.api.endpoints.extensions import get_installed
    import asyncio
    local = tmp_path / "extensions" / "my-ext"
    local.mkdir(parents=True)
    (local / "manifest.json").write_text(json.dumps({"id": "my-ext", "name": "My extension", "desc": "Does a thing"}))
    broken = tmp_path / "extensions" / "broken"
    broken.mkdir()
    (broken / "manifest.json").write_text("not json")
    (tmp_path / "extensions" / "no-manifest").mkdir()
    got = asyncio.run(get_installed({"rootPath": str(tmp_path)}))
    assert got == [
        {"id": "broken", "name": "broken", "desc": "", "author": ""},
        {"id": "my-ext", "name": "My extension", "desc": "Does a thing", "author": ""},
    ]


def test_marketplace_extensions_have_honest_entries():
    from app.api.endpoints.extensions import get_marketplace_data
    data = {e["id"]: e for e in get_marketplace_data()}
    assert data["prettier-formatter"]["name"] == "Trim trailing spaces on save"
    for ext_id in ("editorconfig", "python-starter", "license-mit"):
        assert "run:" in data[ext_id]["main_code"] and "already exists" in data[ext_id]["main_code"]
