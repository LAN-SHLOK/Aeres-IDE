"""The dependency radar against made-up npm, PyPI and OSV answers."""

import json

import httpx
import pytest

from app.agents import dep_scanner
from app.agents.dep_scanner import fetch_release_notes, fingerprint, newest_npm, read_requirements, scan_project


@pytest.fixture
def registry(monkeypatch):
    """npm knows `pkg` 1.0.0-3.0.0 (1.x deprecated), PyPI knows `lib` 1.0-2.0. Version 1.0.0 of pkg is unsafe."""
    def answer(request):
        path = request.url.path
        if request.url.host == "api.osv.dev":
            asked = json.loads(request.content)
            bad = asked["package"]["name"] == "pkg" and asked["version"] == "1.0.0"
            return httpx.Response(200, json={"vulns": [{"id": "CVE-1", "summary": "bad"}]} if bad else {})
        if path == "/pkg":
            return httpx.Response(200, json={
                "dist-tags": {"latest": "3.0.0"}, "repository": {"url": "git+https://github.com/o/pkg.git"},
                "versions": {v: {"deprecated": "old"} if v == "1.5.0" else {} for v in ("1.0.0", "1.5.0", "2.1.0", "2.9.0", "3.0.0", "4.0.0-beta.1")}})
        if path == "/pypi/lib/json":
            return httpx.Response(200, json={"info": {"version": "2.0"}, "releases": {"1.0": [{}], "1.4": [{}], "2.0": [{}]}})
        if path == "/api/v1/crates/crab-lib":
            return httpx.Response(200, json={"crate": {"max_stable_version": "2.0.0"}, "versions": [
                {"num": n, "yanked": n == "1.9.0"} for n in ("2.0.0", "1.9.0", "1.4.0", "0.3.1")]})
        if path == "/github.com/!big/mod/@latest":
            return httpx.Response(200, json={"Version": "v1.6.0", "Time": "2026-01-01T00:00:00Z"})
        return httpx.Response(404)

    client = httpx.AsyncClient
    monkeypatch.setattr(dep_scanner.httpx, "AsyncClient", lambda **k: client(transport=httpx.MockTransport(answer), **k))


def write(folder, files):
    for name, content in files.items():
        path = folder / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content if isinstance(content, str) else json.dumps(content), encoding="utf-8")


@pytest.mark.parametrize("spec,expected", [
    ("*", "3.0.0"), ("latest", "3.0.0"), ("^2.0.0", "2.9.0"), ("~2.1.0", "2.1.0"), ("2.x", "2.9.0"), ("2", "2.9.0"),
    (">=1.0.0 <2", "1.5.0"), (">1", "3.0.0"), ("<=2", "2.9.0"), ("1.0.0 - 2.1.0", "2.1.0"), ("^1.0.0 || ^2.0.0", "2.9.0"),
    ("1.0.0", "1.0.0"), ("9.9.9", None), ("nonsense!", None),
])
def test_npm_ranges(spec, expected):
    assert newest_npm(spec, ["1.0.0", "1.5.0", "2.1.0", "2.9.0", "3.0.0", "4.0.0-beta.1"], "3.0.0") == expected


def test_zero_versions_follow_npm_rules():
    assert newest_npm("^0.2.1", ["0.2.1", "0.2.9", "0.3.0"], "0.3.0") == "0.2.9"


async def test_installed_version_wins_over_lock_and_range(registry, tmp_path):
    write(tmp_path, {"package.json": {"dependencies": {"pkg": "^1.0.0"}},
                     "package-lock.json": {"packages": {"node_modules/pkg": {"version": "1.5.0"}}}})
    dep = (await scan_project(str(tmp_path)))["npm"][0]
    assert (dep["current"], dep["source"], dep["status"]) == ("1.5.0", "lock file", "abandoned")

    write(tmp_path, {"node_modules/pkg/package.json": {"version": "1.0.0"}})
    dep = (await scan_project(str(tmp_path)))["npm"][0]
    assert (dep["current"], dep["source"], dep["status"], len(dep["cves"])) == ("1.0.0", "installed", "critical", 1)
    assert dep["repoUrl"] == "https://github.com/o/pkg"
    assert dep["updateCommand"] == "npm install pkg@latest"


async def test_honest_about_what_cannot_be_checked(registry, tmp_path):
    write(tmp_path, {"package.json": {"dependencies": {"missing": "1.0.0", "x; calc": "1", "local": "file:../x"}}})
    found = {d["name"]: d["status"] for d in (await scan_project(str(tmp_path)))["npm"]}
    assert found == {"missing": "notfound", "x; calc": "notfound", "local": "unknown"}


async def test_rust_packages(registry, tmp_path):
    write(tmp_path, {"Cargo.toml": """[dependencies]
crab-lib = "1.2"
mine = { path = "../mine" }
[target.'cfg(windows)'.dependencies]
old = { version = "0.3, <0.4", package = "crab-lib" }
[dev-dependencies]
missing = "1"
"""})
    found = {(d["name"], d["current"], d["status"]) for d in (await scan_project(str(tmp_path)))["cargo"]}
    assert found == {("crab-lib", "0.3.1", "outdated"), ("missing", "", "notfound")}

    write(tmp_path, {"Cargo.toml": '[dependencies]\ncrab-lib = "1.2"\n'})
    dep = (await scan_project(str(tmp_path)))["cargo"][0]
    assert (dep["current"], dep["source"], dep["importNames"]) == ("1.4.0", "not installed", ["crab_lib"])  # 1.9.0 is yanked
    assert dep["updateCommand"] == "cargo add crab-lib@2.0.0"

    before = fingerprint(str(tmp_path))
    write(tmp_path, {"Cargo.lock": '[[package]]\nname = "crab-lib"\nversion = "1.9.0"\n'})
    dep = (await scan_project(str(tmp_path)))["cargo"][0]
    assert (dep["current"], dep["source"], dep["status"]) == ("1.9.0", "lock file", "abandoned")
    assert fingerprint(str(tmp_path)) != before


async def test_go_modules(registry, tmp_path):
    write(tmp_path, {"go.mod": """module example.com/app
go 1.22
require github.com/Big/mod v1.5.0
require (
\texample.com/private v0.1.0
\tgithub.com/other/thing v1.0.0 // indirect
\texample.com/local v1.0.0
)
replace example.com/local => ../local
"""})
    found = {(d["name"], d["current"], d["latest"], d["status"]) for d in (await scan_project(str(tmp_path)))["go"]}
    assert found == {("github.com/Big/mod", "v1.5.0", "v1.6.0", "outdated"), ("example.com/private", "v0.1.0", "", "unknown")}


async def test_python_packages(registry, tmp_path):
    write(tmp_path, {"requirements.txt": "-r more.txt\nLib<2  # comment\n", "more.txt": "missing==1\n",
                     "sub/pyproject.toml": '[project]\ndependencies = ["lib"]\n'})
    found = [(d["name"], d["current"], d["status"]) for d in (await scan_project(str(tmp_path)))["pypi"]]
    assert sorted(found) == [("Lib", "1.4", "outdated"), ("lib", "2.0", "healthy"), ("missing", "", "notfound")]


async def test_python_environment(registry, tmp_path):
    write(tmp_path, {"requirements.txt": "lib\n", ".venv/Scripts/python.exe": "",
                     ".venv/Lib/site-packages/lib-1.0.dist-info/METADATA": "Metadata-Version: 2.1\nName: lib\nVersion: 1.0\n",
                     ".venv/Lib/site-packages/lib-1.0.dist-info/top_level.txt": "lib_code\n"})
    dep = (await scan_project(str(tmp_path)))["pypi"][0]
    assert (dep["current"], dep["source"], dep["importNames"]) == ("1.0", "installed", ["lib_code"])
    assert ".venv" in dep["updateCommand"] and dep["updateFolder"] == str(tmp_path.resolve())


def test_requirements_that_include_each_other(tmp_path):
    write(tmp_path, {"a.txt": "-r b.txt\none\n", "b.txt": "-r a.txt\ntwo[extra]>=1 ; python_version > '3'\n--index-url x\n./local\n"})
    assert [r.name for r in read_requirements(str(tmp_path / "a.txt"))] == ["two", "one"]


def test_fingerprint_changes_only_with_package_files(tmp_path):
    write(tmp_path, {"package.json": "{}", "code.js": "1"})
    first = fingerprint(str(tmp_path))
    write(tmp_path, {"code.js": "2"})
    assert fingerprint(str(tmp_path)) == first
    write(tmp_path, {"package.json": '{"a": 1}'})
    assert fingerprint(str(tmp_path)) != first


async def test_release_notes_say_what_is_wrong(monkeypatch):
    monkeypatch.setattr(dep_scanner, "get_package_migration_docs", lambda name: [])
    replies = [httpx.Response(200, json={"body": "## Notes\n- BREAKING: x was removed\n- faster", "html_url": "u"}), httpx.Response(403)]
    async with httpx.AsyncClient(transport=httpx.MockTransport(lambda r: replies.pop(0))) as client:
        notes = await fetch_release_notes(client, "https://github.com/o/pkg", "1.0.0", "2.0.0", "pkg")
        assert notes["breakingChanges"][0].startswith("New major version") and "BREAKING: x was removed" in notes["breakingChanges"]
        assert "60" in (await fetch_release_notes(client, "https://github.com/o/pkg", "1", "2", "pkg"))["error"]


@pytest.mark.parametrize("encoding", ["utf-16", "utf-16-le", "utf-8-sig"])
def test_requirements_saved_by_powershell(tmp_path, encoding):
    """FEAT-17: `pip freeze > requirements.txt` in Windows PowerShell 5 writes UTF-16."""
    (tmp_path / "requirements.txt").write_bytes("requests==2.31.0\r\nflask==3.0.0\r\n".encode(encoding))
    assert [r.name for r in read_requirements(str(tmp_path / "requirements.txt"))] == ["requests", "flask"]
