import json
from pathlib import Path

from fastapi.testclient import TestClient

from app.server import app

client = TestClient(app)


def test_health_names_the_version_of_the_app():
    app_config = Path(__file__).parents[2] / "desktop-client/src-tauri/tauri.conf.json"
    r = client.get("/api/health")
    assert r.json() == {"status": "ok", "version": json.loads(app_config.read_text(encoding="utf-8"))["version"]}
