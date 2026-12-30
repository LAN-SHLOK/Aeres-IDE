"""Checks a project's packages against npm, PyPI, crates.io, the Go proxy and the OSV list of known vulnerabilities.

The version that counts is the installed one. When a package is not installed, the lock file is used,
and then the newest version that the project allows (what an install would fetch today).
"""

import asyncio
import hashlib
import importlib.metadata
import json
import os
import re
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict, List, Optional
from urllib.parse import quote

import httpx
from packaging.requirements import InvalidRequirement, Requirement
from packaging.utils import canonicalize_name
from packaging.version import InvalidVersion, Version

from app.rag_engine.vector_db import get_package_migration_docs

OSV_API = "https://api.osv.dev/v1/query"
NPM_REGISTRY = "https://registry.npmjs.org"
PYPI_API = "https://pypi.org/pypi"
CRATES_API = "https://crates.io/api/v1/crates"
GO_PROXY = "https://proxy.golang.org"
OSV_NAMES = {"npm": "npm", "pypi": "PyPI", "cargo": "crates.io", "go": "Go"}

SKIP_DIRS = {"node_modules", "venv", ".venv", "env", ".git", "dist", "build", "target", "__pycache__", ".next", "site-packages", "vendor"}
MANIFESTS = ("package.json", "requirements.txt", "pyproject.toml", "Cargo.toml", "go.mod")
LOCK_FILES = ("package-lock.json", "npm-shrinkwrap.json")
OTHER_LOCK_FILES = ("Cargo.lock",)
STALE_DAYS = 730
PARALLEL_REQUESTS = 20


# ── Project files ──

def _find(root: str, names: tuple) -> List[str]:
    found = []
    for folder, dirs, files in os.walk(root):
        dirs[:] = [d for d in dirs if d not in SKIP_DIRS]
        found += [os.path.join(folder, f) for f in files if f in names]
    return found


def fingerprint(root: str) -> str:
    """Changes only when a file with package versions changes."""
    parts = []
    for path in sorted(_find(root, MANIFESTS + LOCK_FILES + OTHER_LOCK_FILES)):
        try:
            with open(path, "rb") as f:
                parts.append(path + hashlib.sha256(f.read()).hexdigest())
        except OSError:
            continue
    return hashlib.sha256("\n".join(parts).encode()).hexdigest()


def _read_text(path: str) -> str:
    """A manifest as text, whatever Windows saved it as. `pip freeze > requirements.txt` in
    Windows PowerShell 5 writes UTF-16, which read as UTF-8 gave no packages at all (FEAT-17)."""
    with open(path, "rb") as f:
        raw = f.read()
    if raw.startswith((b"\xff\xfe", b"\xfe\xff")):
        return raw.decode("utf-16", errors="replace")
    sample = raw[:200]
    if len(sample) >= 4 and sample[1::2].count(0) > len(sample) // 4:  # UTF-16 without its mark
        return raw.decode("utf-16-le", errors="replace")
    if len(sample) >= 4 and sample[0::2].count(0) > len(sample) // 4:
        return raw.decode("utf-16-be", errors="replace")
    return raw.decode("utf-8-sig", errors="replace")


def _read_json(path) -> dict:
    try:
        data = json.loads(_read_text(path))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def _folders_up(folder: str, root: str):
    """The folder and its parents, up to the project root."""
    current, root = Path(folder).resolve(), Path(root).resolve()
    while True:
        yield current
        if current == root or root not in current.parents:
            return
        current = current.parent


def _installed_npm(name: str, folder: str, root: str) -> tuple:
    """(version, where it was found) or (None, None)."""
    for parent in _folders_up(folder, root):
        version = _read_json(parent / "node_modules" / name / "package.json").get("version")
        if version:
            return version, "installed"
    start = Path(folder).resolve()
    for parent in _folders_up(folder, root):
        for lock_name in LOCK_FILES:
            lock = _read_json(parent / lock_name)
            packages = lock.get("packages") or {}
            own = start.relative_to(parent).as_posix()
            for key in (f"{own}/node_modules/{name}", f"node_modules/{name}"):
                if (packages.get(key) or {}).get("version"):
                    return packages[key]["version"], "lock file"
            old_format = (lock.get("dependencies") or {}).get(name)
            if isinstance(old_format, dict) and old_format.get("version"):
                return old_format["version"], "lock file"
    return None, None


def _python_environment(folder: str, root: str) -> Dict[str, importlib.metadata.Distribution]:
    for parent in _folders_up(folder, root):
        for env in (".venv", "venv", "env"):
            places = [parent / env / "Lib" / "site-packages", *(parent / env / "lib").glob("python*/site-packages")]
            places = [str(p) for p in places if p.is_dir()]
            if places:
                return {canonicalize_name(d.metadata["Name"]): d
                        for d in importlib.metadata.distributions(path=places) if d.metadata["Name"]}
    return {}


def _import_names(dist: Optional[importlib.metadata.Distribution], name: str) -> List[str]:
    """What the code writes after `import`: pyyaml is imported as yaml."""
    if dist:
        names = (dist.read_text("top_level.txt") or "").split()
        if not names:
            names = {f.parts[0].removesuffix(".py") for f in dist.files or []
                     if f.suffix == ".py" and (len(f.parts) > 1 or f.name != "__init__.py")}
        names = sorted(n for n in names if n.isidentifier() and not n.startswith("_"))
        if names:
            return names[:5]
    known = {"pyyaml": "yaml", "pillow": "PIL", "beautifulsoup4": "bs4", "scikit-learn": "sklearn", "opencv-python": "cv2",
             "python-dotenv": "dotenv", "python-jose": "jose", "python-dateutil": "dateutil", "protobuf": "google"}
    return [known.get(canonicalize_name(name), name.replace("-", "_"))]


def _update_command(ecosystem: str, name: str, folder: str, root: str) -> Dict[str, str]:
    """The command that updates a package, and the folder where it must run."""
    parents = list(_folders_up(folder, root))
    if ecosystem == "npm":
        for parent in parents:
            for lock, command in (("package-lock.json", "npm install"), ("pnpm-lock.yaml", "pnpm add"), ("yarn.lock", "yarn add")):
                if (parent / lock).is_file():
                    return {"updateCommand": f"{command} {name}@latest", "updateFolder": folder}
        return {"updateCommand": f"npm install {name}@latest", "updateFolder": folder}
    for parent in parents:
        for env in (".venv", "venv", "env"):
            for python in (("Scripts", "python.exe"), ("bin", "python")):
                if (parent / env / python[0] / python[1]).is_file():
                    program = os.path.join(".", env, *python)
                    return {"updateCommand": f"{program} -m pip install --upgrade {name}", "updateFolder": str(parent)}
    return {"updateCommand": f"python -m pip install --upgrade {name}", "updateFolder": folder}


# ── Versions ──

def _npm_number(version: str) -> Optional[tuple]:
    match = re.match(r"^v?(\d+)\.(\d+)\.(\d+)(-)?", version)
    return (tuple(int(n) for n in match.groups()[:3])) if match and not match.group(4) else None


def _npm_allows(spec: str, version: tuple) -> Optional[bool]:
    """Does the range allow this version? None when the range is written in a way we do not know."""
    for alternative in spec.split("||"):
        alternative = re.sub(r"([<>=~^]+)\s+", r"\1", alternative.strip())
        between = re.match(r"^(\S+) - (\S+)$", alternative)
        if between:
            alternative = f">={between.group(1)} <={between.group(2)}"
        ok = True
        for part in alternative.split() or ["*"]:
            match = re.match(r"^(\^|~|>=|<=|>|<|=)?v?(\d+|[xX*])(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?(?:[-+].*)?$", part)
            if not match:
                return None
            sign = match.group(1) or ""
            numbers = []
            for n in match.groups()[1:]:
                if n is None or not n.isdigit():
                    break
                numbers.append(int(n))
            low = tuple((numbers + [0, 0, 0])[:3])
            if not numbers:
                continue
            if sign == "^":
                # The first number that is not zero must stay the same
                keep = next((i for i, n in enumerate(numbers) if n), len(numbers) - 1) + 1
            elif sign == "~":
                keep = min(2, len(numbers))
            else:
                keep = len(numbers)
            same = version[:keep] == low[:keep]
            ok = ok and {"^": same and version >= low, "~": same and version >= low, "": same, "=": same,
                         ">=": version >= low, ">": version > low and not (keep < 3 and same),
                         "<": version < low, "<=": version <= low or (keep < 3 and same)}[sign]
        if ok:
            return True
    return False


def newest_npm(spec: str, versions: List[str], latest: str) -> Optional[str]:
    """What `npm install` would choose."""
    spec = spec.strip()
    if spec in ("", "*", "latest"):
        return latest or None
    if spec in versions:
        return spec
    best = None
    for text in versions:
        number = _npm_number(text)
        if number is None:
            continue
        allowed = _npm_allows(spec, number)
        if allowed is None:
            return None
        if allowed and (best is None or number > best[0]):
            best = (number, text)
    return best[1] if best else None


def _is_older(version: str, latest: str, ecosystem: str) -> bool:
    if ecosystem != "pypi":
        a, b = _npm_number(version), _npm_number(latest)
        if ecosystem == "go" and a is None and b is None:
            return version != latest  # versions made from a commit date
        return bool(b and (a is None or a < b))
    try:
        return Version(version) < Version(latest)
    except InvalidVersion:
        return version != latest


# ── Online checks ──

async def check_osv(client, name: str, version: str, ecosystem: str) -> Optional[List[Dict]]:
    """Known vulnerabilities, or None when the lookup failed (which does not mean "safe")."""
    try:
        resp = await client.post(OSV_API, json={
            "version": version.removeprefix("v"), "package": {"name": name, "ecosystem": OSV_NAMES[ecosystem]}})
        resp.raise_for_status()
        return [{"id": v["id"], "summary": v.get("summary", "")[:150]} for v in resp.json().get("vulns", [])]
    except Exception as e:
        print(f"[Dep Scanner] Security lookup failed for {name}: {e}", file=sys.stderr)
        return None


def _days_since(date: str) -> int:
    try:
        published = datetime.fromisoformat(date.replace("Z", "+00:00"))
    except ValueError:
        return 0
    if published.tzinfo is None:
        published = published.replace(tzinfo=timezone.utc)
    return (datetime.now(timezone.utc) - published).days


def github_repo(url: str) -> str:
    match = re.search(r"github(?:\.com)?[/:](?!sponsors/|orgs/)([\w.-]+/[\w.-]+)", url or "")
    return match.group(1).removesuffix(".git") if match else ""


def _entry(name: str, ecosystem: str, spec: str, status: str, note: str = "", **more) -> Dict:
    return {"name": name, "ecosystem": ecosystem, "spec": spec, "status": status, "note": note, "current": "", "latest": "",
            "cves": [], **more}


async def _finish(client, entry: Dict, deprecated: str) -> Dict:
    """Look up vulnerabilities and decide the status."""
    cves = await check_osv(client, entry["name"], entry["current"], entry["ecosystem"])
    if cves is None:
        status = "unknown"
    elif cves:
        status = "critical"
    elif deprecated:
        status = "abandoned"
    elif _is_older(entry["current"], entry["latest"], entry["ecosystem"]):
        status = "outdated"
    else:
        status = "healthy"
    return {**entry, "status": status, "cves": cves or [], "securityCheckFailed": cves is None,
            "deprecated": bool(deprecated), "deprecationMsg": deprecated,
            "isStale": entry["daysSincePublish"] > STALE_DAYS}


async def scan_single_npm(client, name: str, spec: str, folder: str, root: str) -> Dict:
    # The name is also used in a terminal command and as a folder name
    if not re.fullmatch(r"(@[\w.~-]+/)?[\w~-][\w.~-]*", name):
        return _entry(name, "npm", spec, "notfound", "This is not a valid npm package name.")
    version, source = _installed_npm(name, folder, root)
    if re.match(r"^(file:|link:|workspace:|catalog:|git|https?:|npm:|[\w.-]+/)", spec):
        return _entry(name, "npm", spec, "unknown", "Local, Git or renamed package: it cannot be looked up on npm.", current=version or "")
    try:
        resp = await client.get(f"{NPM_REGISTRY}/{quote(name, safe='@')}")
        if resp.status_code == 404:
            return _entry(name, "npm", spec, "notfound", "npm has no package with this name. Check the spelling: a wrong name can be a security risk.")
        resp.raise_for_status()
        data = resp.json()
    except (httpx.HTTPError, ValueError) as e:
        return _entry(name, "npm", spec, "unknown", f"npm did not answer: {type(e).__name__}", current=version or "")
    latest = data.get("dist-tags", {}).get("latest", "")
    versions = data.get("versions", {})
    if not version:
        version, source = newest_npm(spec, list(versions), latest), "not installed"
        if not version:
            return _entry(name, "npm", spec, "unknown", "Not installed, and no version matches what the project asks for.", latest=latest)
    info = versions.get(version) or versions.get(latest) or {}
    repo = data.get("repository") or ""
    repo = github_repo(repo.get("url", "") if isinstance(repo, dict) else repo)
    license_name = info.get("license", "unknown")
    return await _finish(client, _entry(
        name, "npm", spec, "", current=version, source=source, latest=latest,
        license=license_name if isinstance(license_name, str) else "see package",
        daysSincePublish=_days_since(data.get("time", {}).get(latest, "")), summary=data.get("description") or "",
        repoUrl=f"https://github.com/{repo}" if repo else "", changelogUrl=f"https://github.com/{repo}/releases" if repo else "",
        homepage=data.get("homepage") or "", importNames=[name],
        **_update_command("npm", name, folder, root),
    ), str(info.get("deprecated") or ""))


async def scan_single_pypi(client, requirement: Requirement, dist, folder: str, root: str) -> Dict:
    name, spec = requirement.name, str(requirement.specifier)
    imports = _import_names(dist, name)
    if requirement.url:
        return _entry(name, "pypi", requirement.url, "unknown", "Installed from a link: it cannot be looked up on PyPI.")
    try:
        resp = await client.get(f"{PYPI_API}/{canonicalize_name(name)}/json")
        if resp.status_code == 404:
            return _entry(name, "pypi", spec, "notfound", "PyPI has no package with this name. Check the spelling: a wrong name can be a security risk.")
        resp.raise_for_status()
        data = resp.json()
    except (httpx.HTTPError, ValueError) as e:
        return _entry(name, "pypi", spec, "unknown", f"PyPI did not answer: {type(e).__name__}", current=dist.version if dist else "")
    info = data.get("info", {})
    latest = info.get("version", "")
    releases = data.get("releases", {})
    version, source = (dist.version, "installed") if dist else (None, "not installed")
    if not version:
        usable = []
        for text, files in releases.items():
            try:
                if files and not all(f.get("yanked") for f in files):
                    usable.append(Version(text))
            except InvalidVersion:
                continue
        allowed = list(requirement.specifier.filter(usable))
        if not allowed:
            return _entry(name, "pypi", spec, "unknown", "Not installed, and no version matches what the project asks for.", latest=latest)
        version = str(max(allowed))
    urls = {k.lower(): v for k, v in (info.get("project_urls") or {}).items()}
    repo = next((r for r in map(github_repo, [*urls.values(), info.get("home_page") or ""]) if r), "")
    inactive = any("Inactive" in c for c in info.get("classifiers", []))
    files = releases.get(latest) or [{}]
    return await _finish(client, _entry(
        name, "pypi", spec, "", current=version, source=source, latest=latest,
        license=(info.get("license_expression") or info.get("license") or "unknown").split("\n")[0][:40],
        daysSincePublish=_days_since(files[-1].get("upload_time", "")), summary=info.get("summary") or "",
        repoUrl=f"https://github.com/{repo}" if repo else "",
        changelogUrl=urls.get("changelog") or urls.get("changes") or urls.get("release notes") or "",
        docsUrl=urls.get("documentation") or urls.get("docs") or "", homepage=info.get("home_page") or "",
        importNames=imports,
        **_update_command("pypi", name, folder, root),
    ), "Its authors marked this package as inactive." if inactive else "")


def _read_toml(path) -> dict:
    import tomllib
    try:
        return tomllib.loads(_read_text(path))
    except (OSError, ValueError):
        return {}


def read_cargo(path: str) -> Dict[str, str]:
    """{crate: version range} of the packages that come from crates.io."""
    data = _read_toml(path)
    places = [data, data.get("workspace") or {}, *(data.get("target") or {}).values()]
    found = {}
    for place in places:
        for group in ("dependencies", "dev-dependencies", "build-dependencies"):
            for name, spec in (place.get(group) or {}).items():
                if isinstance(spec, dict):
                    # Local, Git and private packages, and "same as in the workspace", have nothing to look up here
                    if any(k in spec for k in ("path", "git", "registry", "workspace")):
                        continue
                    name, spec = spec.get("package", name), spec.get("version")
                if isinstance(spec, str):
                    found[name] = spec
    return found


def _cargo_range(spec: str) -> str:
    """Cargo's "1.2, <1.5" in npm's way of writing: "^1.2 <1.5"."""
    parts = [p.strip() for p in spec.split(",")]
    return " ".join(f"^{p}" if p[:1].isdigit() and "*" not in p else p.replace("*", "x") for p in parts if p)


def _locked_cargo(name: str, wanted: str, folder: str, root: str) -> Optional[str]:
    for parent in _folders_up(folder, root):
        packages = _read_toml(parent / "Cargo.lock").get("package")
        if packages:
            return newest_npm(wanted, [p["version"] for p in packages if p.get("name") == name and p.get("version")], "")
    return None


async def scan_single_cargo(client, name: str, spec: str, folder: str, root: str) -> Dict:
    if not re.fullmatch(r"[A-Za-z][\w-]*", name):
        return _entry(name, "cargo", spec, "notfound", "This is not a valid crate name.")
    wanted = _cargo_range(spec)
    version = _locked_cargo(name, wanted, folder, root)
    source = "lock file" if version else "not installed"
    try:
        resp = await client.get(f"{CRATES_API}/{name}", headers={"User-Agent": "aeres-ide"})
        if resp.status_code == 404:
            return _entry(name, "cargo", spec, "notfound", "crates.io has no package with this name. Check the spelling: a wrong name can be a security risk.")
        resp.raise_for_status()
        data = resp.json()
    except (httpx.HTTPError, ValueError) as e:
        return _entry(name, "cargo", spec, "unknown", f"crates.io did not answer: {type(e).__name__}", current=version or "")
    crate, versions = data.get("crate", {}), {v["num"]: v for v in data.get("versions", [])}
    latest = crate.get("max_stable_version") or crate.get("newest_version") or ""
    version = version or newest_npm(wanted, [n for n, v in versions.items() if not v.get("yanked")], latest)
    if not version:
        return _entry(name, "cargo", spec, "unknown", "Not in Cargo.lock, and no version matches what the project asks for.", latest=latest)
    info = versions.get(version) or {}
    repo = github_repo(crate.get("repository") or "")
    return await _finish(client, _entry(
        name, "cargo", spec, "", current=version, source=source, latest=latest, license=info.get("license") or "unknown",
        daysSincePublish=_days_since((versions.get(latest) or {}).get("created_at") or ""), summary=(crate.get("description") or "").strip(),
        repoUrl=f"https://github.com/{repo}" if repo else "", changelogUrl=f"https://github.com/{repo}/releases" if repo else "",
        docsUrl=crate.get("documentation") or f"https://docs.rs/{name}", homepage=crate.get("homepage") or "",
        importNames=[name.replace("-", "_")], updateCommand=f"cargo add {name}@{latest}", updateFolder=folder,
    ), "This version was withdrawn (yanked) by its authors." if info.get("yanked") else "")


def read_go_mod(path: str) -> Dict[str, str]:
    """{module: version} that the project asks for itself, without the ones other modules need."""
    try:
        text = _read_text(path)
    except OSError:
        return {}
    blocks = re.findall(r"^require\s*\(([^)]*)\)", text, re.M) + re.findall(r"^require\s+([^(\n]+)$", text, re.M)
    lines = [line.strip() for block in blocks for line in block.splitlines()]
    found = [re.match(r'"?([\w.~/-]+)"?\s+(v[\w.+-]+)', line) for line in lines if "// indirect" not in line]
    replaced = set(re.findall(r"^(?:replace\s+|\s+)([\w.~/-]+)(?:\s+v\S+)?\s+=>", text, re.M))
    return {m.group(1): m.group(2) for m in found if m and m.group(1) not in replaced}


async def scan_single_go(client, name: str, version: str, folder: str) -> Dict:
    escaped = re.sub(r"[A-Z]", lambda m: "!" + m.group().lower(), name)
    try:
        resp = await client.get(f"{GO_PROXY}/{quote(escaped, safe='!/~')}/@latest")
        if resp.status_code in (404, 410):
            return _entry(name, "go", version, "unknown", "The public Go proxy does not know this module. It may be private or misspelled.", current=version)
        resp.raise_for_status()
        data = resp.json()
    except (httpx.HTTPError, ValueError) as e:
        return _entry(name, "go", version, "unknown", f"The Go proxy did not answer: {type(e).__name__}", current=version)
    repo = github_repo("https://" + name if name.startswith("github.com/") else (data.get("Origin") or {}).get("URL", ""))
    return await _finish(client, _entry(
        name, "go", version, "", current=version, source="go.mod", latest=data.get("Version", ""), license="see package",
        daysSincePublish=_days_since(data.get("Time", "")), summary="",
        repoUrl=f"https://github.com/{repo}" if repo else "", changelogUrl=f"https://github.com/{repo}/releases" if repo else "",
        docsUrl=f"https://pkg.go.dev/{name}", homepage="", importNames=[name],
        updateCommand=f"go get {name}@latest", updateFolder=folder,
    ), "")


def read_requirements(path: str, seen: Optional[set] = None) -> List[Requirement]:
    """Includes files named with -r. Lines that are options or local paths are left out."""
    seen = seen if seen is not None else set()
    path = os.path.realpath(path)
    if path in seen:
        return []
    seen.add(path)
    try:
        text = _read_text(path).replace("\\\n", " ")
    except OSError:
        return []
    found = []
    for line in text.splitlines():
        line = re.split(r"\s+#|^#|\s+--hash", line.strip())[0].strip()
        include = re.match(r"^(?:-r|--requirement)[ =]*(\S+)", line)
        if include:
            found += read_requirements(os.path.join(os.path.dirname(path), include.group(1)), seen)
        elif line and not line.startswith("-"):
            try:
                found.append(Requirement(line))
            except InvalidRequirement:
                continue
    return found


def _read_pyproject(path: str) -> List[Requirement]:
    import tomllib
    try:
        project = tomllib.loads(_read_text(path)).get("project", {})
        return [Requirement(r) for r in project.get("dependencies", [])]
    except (OSError, ValueError, AttributeError, TypeError):
        return []


async def scan_project(root: str) -> Dict:
    npm, python, cargo, go = {}, {}, {}, {}  # one job per package and folder
    for path in _find(root, MANIFESTS):
        folder = os.path.dirname(path)
        if path.endswith("package.json"):
            package = _read_json(path)
            for group in ("dependencies", "devDependencies", "optionalDependencies"):
                for name, spec in (package.get(group) or {}).items():
                    if isinstance(spec, str):
                        npm[(name, spec, folder)] = None
        elif path.endswith("Cargo.toml"):
            cargo.update({(name, spec, folder): None for name, spec in read_cargo(path).items()})
        elif path.endswith("go.mod"):
            go.update({(name, version, folder): None for name, version in read_go_mod(path).items()})
        else:
            requirements = _read_pyproject(path) if path.endswith(".toml") else read_requirements(path)
            for requirement in requirements:
                python[(canonicalize_name(requirement.name), folder)] = requirement
    environments = {folder: await asyncio.to_thread(_python_environment, folder, root) for _, folder in python}

    slots = asyncio.Semaphore(PARALLEL_REQUESTS)

    async def limited(job):
        async with slots:
            return await job

    async with httpx.AsyncClient(timeout=20, follow_redirects=True) as client:
        found = await asyncio.gather(
            *(limited(scan_single_npm(client, name, spec, folder, root)) for name, spec, folder in npm),
            *(limited(scan_single_pypi(client, r, environments[folder].get(name), folder, root)) for (name, folder), r in python.items()),
            *(limited(scan_single_cargo(client, name, spec, folder, root)) for name, spec, folder in cargo),
            *(limited(scan_single_go(client, name, version, folder)) for name, version, folder in go),
        )
    # The same version in several folders is one result
    unique = {(d["ecosystem"], d["name"].lower(), d["current"], d["status"]): d for d in reversed(found)}
    result = {"npm": [], "pypi": [], "cargo": [], "go": [], "fingerprint": fingerprint(root)}
    for dep in reversed(unique.values()):
        result[dep["ecosystem"]].append(dep)
    return result


async def fetch_release_notes(client, repo_url: str, current: str, latest: str, name: str) -> Dict:
    """What changed: from the saved migration guide, otherwise from the newest GitHub release."""
    notes, source = "", ""
    saved = await asyncio.to_thread(get_package_migration_docs, name)
    if saved:
        notes, source = "\n\n".join(d["document"] for d in saved[:4])[:2000], saved[0]["source_url"]
    elif github_repo(repo_url):
        try:
            resp = await client.get(f"https://api.github.com/repos/{github_repo(repo_url)}/releases/latest",
                                    headers={"Accept": "application/vnd.github+json"})
        except httpx.HTTPError as e:
            return {"error": f"GitHub did not answer: {type(e).__name__}"}
        if resp.status_code in (403, 429):
            return {"error": "GitHub allows only 60 of these requests per hour. Try again later."}
        if resp.status_code == 200:
            release = resp.json()
            notes, source = (release.get("body") or f"Newest release: {release.get('tag_name', '')}")[:2000], release.get("html_url", "")
    changes = []
    for line in notes.splitlines():
        line = line.strip().lstrip("*-# ")
        if len(line) > 5 and re.search(r"breaking|removed|deprecated|no longer", line, re.I) and line[:200] not in changes:
            changes.append(line[:200])
    major = [re.match(r"\d+", (v or "").removeprefix("v")) for v in (current, latest)]
    if all(major) and int(major[1].group()) > int(major[0].group()):
        changes.insert(0, f"New major version: {current} → {latest}. Read the migration guide before you update.")
    return {"migrationNotes": notes, "breakingChanges": changes[:6], "source": source}
