"""Git endpoints for the AERES-IDE backend."""

from __future__ import annotations

import asyncio
import os
import re
import shlex
from typing import Literal

from fastapi import APIRouter, Depends, Header, HTTPException, Query
from pydantic import BaseModel

from app.core.safe_git import folder_trusted, run_git_sync


async def _trust_dependency(x_aeres_trusted: str | None = Header(None)):
    """The app says whether the user trusts the folder. Without trust, the project's git programs stay off.
    async: a plain def would run in a worker thread, and the value would not reach the endpoint."""
    folder_trusted.set(x_aeres_trusted == "1")


router = APIRouter(dependencies=[Depends(_trust_dependency)])


class GitError(RuntimeError):
    """Git said no. The text is what Git printed."""


async def _run_git(args: str | list[str], cwd: str, extra_env: dict | None = None) -> str:
    """Run a git command and return stdout. Pass a list when an argument comes from the user."""
    parsed_args = shlex.split(args, posix=True) if isinstance(args, str) else args
    trusted = folder_trusted.get()  # read here: the worker thread does not see this request's context
    proc = await asyncio.to_thread(run_git_sync, parsed_args, cwd, extra_env, trusted)

    out_str = proc.stdout.decode("utf-8", errors="replace")
    err_str = proc.stderr.decode("utf-8", errors="replace")
    
    if proc.returncode != 0:
        if not err_str:
            err_str = out_str
        raise GitError(err_str.strip() or f"Git command failed with exit code {proc.returncode}")
        
    return out_str


def _pathspec(file: str) -> str:
    """Exactly this file, counted from the top of the repository (as "git status" prints it)."""
    return f":(top,literal){file}"


# ── Pydantic Models ──────────────────────────────────────────────────────────

class GitPathRequest(BaseModel):
    path: str

class GitBranchRequest(BaseModel):
    path: str
    name: str
    checkout: bool = False

class GitStageRequest(BaseModel):
    path: str
    files: list[str] = []

class GitCommitRequest(BaseModel):
    path: str
    message: str = ""
    amend: bool = False

class GitLogin(BaseModel):
    path: str
    username: str | None = None
    token: str | None = None

class GitPushRequest(GitLogin):
    force: bool = False

class GitResolveRequest(BaseModel):
    path: str
    file: str
    side: Literal["ours", "theirs", "done"]

class GitDiscardRequest(BaseModel):
    path: str
    file: str


# Git asks this helper for the login. It reads it from the environment, so the token is never part of a command.
_LOGIN_HELPER = '!f() { test "$1" = get && printf "username=%s\\npassword=%s\\n" "$AERES_GIT_USER" "$AERES_GIT_TOKEN"; }; f'


async def _run_remote(args: list[str], body: GitLogin) -> str:
    if not (body.username and body.token):
        return await _run_git(args, body.path)
    login = ["-c", "credential.helper=", "-c", f"credential.helper={_LOGIN_HELPER}"]
    return await _run_git(login + args, body.path, {"AERES_GIT_USER": body.username, "AERES_GIT_TOKEN": body.token})


# ── GET Endpoints ─────────────────────────────────────────────────────────────

@router.get("/status")
async def git_status(path: str = Query(...)):
    """Get git status for a repository path."""
    # -z keeps names with spaces, quotes and non-English letters exactly as they are
    entries = (await _run_git("status --porcelain --branch -z", path)).split("\0")

    branch = "unknown"
    files = []
    remaining = iter(entries)
    for entry in remaining:
        if entry.startswith("## "):
            branch = entry[3:].removeprefix("No commits yet on ").split("...")[0].strip()
        elif len(entry) > 3:
            files.append({"x": entry[0], "y": entry[1], "path": entry[3:]})
            if entry[0] in "RC" or entry[1] in "RC":
                next(remaining, None)  # the old name of a renamed file

    top, merge_head = (await _run_git(["rev-parse", "--show-toplevel", "--git-path", "MERGE_HEAD"], path)).splitlines()[:2]
    return {"branch": branch, "files": files, "root": top, "merging": os.path.exists(os.path.join(path, merge_head))}


@router.get("/diff")
async def git_diff(path: str = Query(...), file: str = Query(""), staged: bool = Query(False)):
    args = ["diff", "--cached"] if staged else ["diff"]
    if file:
        args += ["--", _pathspec(file)]
    output = await _run_git(args, path)
    return {"diff": output}


@router.get("/blame")
async def git_blame_line(path: str = Query(...), file: str = Query(...), line: int = Query(..., ge=1)):
    """Return author, time and summary of the last commit touching one line (blame is null if unavailable)."""
    try:
        out = await _run_git(["blame", "--porcelain", "-L", f"{line},{line}", "--", file.replace("\\", "/")], path)
    except Exception:
        return {"blame": None}  # not a repo, untracked file, or line not committed yet
    lines = out.splitlines()
    if not lines or lines[0].startswith("0" * 40):
        return {"blame": None}
    fields = dict(l.split(" ", 1) for l in lines[1:] if " " in l and not l.startswith("\t"))
    return {"blame": {
        "author": fields.get("author", ""),
        "time": int(fields.get("author-time", 0)),
        "summary": fields.get("summary", ""),
    }}


@router.get("/branches")
async def git_branches(path: str = Query(...)):
    output = await _run_git("branch -a", path)
    local = []
    remote = []
    current = ""
    for line in output.splitlines():
        if not line.strip(): continue
        is_current = line.startswith("*")
        name = line[2:].strip()
        if is_current:
            current = name
        if name.startswith("remotes/"):
            remote.append(name.replace("remotes/", ""))
        else:
            local.append(name)
    return {"local": local, "remote": remote, "current": current}


@router.get("/log")
async def git_log(path: str = Query(...), n: int = Query(30)):
    # Unit separator between fields and the subject last: a "|" in a message used to split it (GIT-15)
    output = await _run_git(["log", "-n", str(n), "--pretty=format:%h%x1f%an%x1f%ar%x1f%s"], path)
    logs = []
    for line in output.splitlines():
        parts = line.split("\x1f", 3)
        if len(parts) == 4:
            logs.append({"hash": parts[0], "author": parts[1], "date": parts[2], "message": parts[3]})
    return {"log": logs}


def _parse_refs(decoration: str) -> tuple[list[dict], bool]:
    """Turn git's %D (with --decorate=full) into typed refs, plus whether HEAD is here."""
    refs, is_head = [], False
    for part in filter(None, decoration.split(", ")):
        if part == "HEAD" or part.startswith("HEAD -> "):
            is_head = True
            part = part[len("HEAD -> "):]
        part = part.removeprefix("tag: ")
        for prefix, kind in (("refs/heads/", "branch"), ("refs/remotes/", "remote"), ("refs/tags/", "tag")):
            if part.startswith(prefix) and not part.endswith("/HEAD"):
                refs.append({"type": kind, "name": part[len(prefix):]})
    return refs, is_head


@router.get("/graph")
async def git_graph(path: str = Query(...), n: int = Query(50, ge=1, le=5000), all: bool = Query(False)):
    """Commits with parents and refs, for drawing the commit graph."""
    try:
        await _run_git("rev-parse --verify HEAD", path)
    except RuntimeError as e:
        if "not a git repository" in str(e):
            raise HTTPException(status_code=400, detail=str(e))
        return {"commits": [], "has_more": False}  # repository without commits

    if all:
        revs = "HEAD --branches --remotes --tags"
    else:
        revs = "HEAD"
        try:
            await _run_git("rev-parse --verify @{upstream}", path)
            revs = "HEAD @{upstream}"
        except RuntimeError:
            pass  # no upstream branch configured

    # Ask for one extra commit to know whether there are more
    output = await _run_git(
        f"log -n {n + 1} --topo-order --decorate=full --format=%H%x1f%P%x1f%an%x1f%at%x1f%D%x1f%s {revs} --", path
    )
    commits = []
    for line in output.split("\n"):
        parts = line.split("\x1f", 5)
        if len(parts) != 6:
            continue
        refs, is_head = _parse_refs(parts[4])
        commits.append({
            "id": parts[0], "parents": parts[1].split(), "author": parts[2], "time": int(parts[3]),
            "refs": refs, "is_head": is_head, "subject": parts[5],
        })
    return {"commits": commits[:n], "has_more": len(commits) > n}


@router.get("/commit-files")
async def git_commit_files(path: str = Query(...), commit: str = Query(...)):
    """Files changed by one commit (merges are compared with their first parent)."""
    if not re.fullmatch(r"[0-9a-fA-F]{7,64}", commit):
        raise HTTPException(status_code=400, detail="Invalid commit hash")
    output = await _run_git(f"show --first-parent -m --no-renames --name-status -z --format= {commit}", path)
    fields = output.strip("\0\n").split("\0")
    return {"files": [{"status": s, "path": p} for s, p in zip(fields[::2], fields[1::2])]}


# ── POST Endpoints ────────────────────────────────────────────────────────────

@router.post("/init")
async def git_init(body: GitPathRequest):
    try:
        await _run_git("init", body.path)
        return {"success": True}
    except Exception as e:
        return {"success": False, "error": str(e) or repr(e)}


# Files that should not be uploaded: secrets, and folders that tools create again
_SECRET_FILE = re.compile(r"(^|/)(\.env(\.(?!example$|sample$|template$)[^/]*)?|[^/]*\.(pem|key|pfx|p12|keystore|jks)|id_(rsa|dsa|ecdsa|ed25519)|credentials\.json|\.npmrc|\.pypirc)$", re.IGNORECASE)
_BULKY_DIR = re.compile(r"(^|/)(node_modules|venv|\.venv|__pycache__|\.next|target|dist|build)/")

# Always suggested: they protect passwords and keys
_SECRET_RULES = [(".env", "Passwords and keys"), (".env.*", "Passwords and keys"),
                 ("!.env.example", "Keeps the example file, which has no secrets"),
                 ("*.pem", "Keys and certificates"), ("*.key", "Keys and certificates")]
_OS_RULES = [(".DS_Store", "macOS folder data"), ("Thumbs.db", "Windows picture previews")]


def _norm_rule(rule: str) -> str:
    """One way to write a rule, so "node_modules", "/node_modules/" and "**/node_modules" match."""
    rule = rule.strip()
    neg = rule.startswith("!")
    if neg:
        rule = rule[1:].strip()
    while rule.startswith("**/"):
        rule = rule[3:]
    rule = rule.strip("/")
    return ("!" if neg else "") + rule


def _existing_rules(text: str) -> set[str]:
    return {_norm_rule(line) for line in text.splitlines() if line.strip() and not line.lstrip().startswith("#")}


def _project_types(top: str) -> list[str]:
    """What kind of project the top folder holds, from the files there."""
    try:
        names = set(os.listdir(top))
    except OSError:
        return []
    lower = {n.lower() for n in names}
    types = []
    if "package.json" in lower:
        types.append("node")
    if lower & {"pyproject.toml", "requirements.txt", "setup.py", "setup.cfg", "pipfile"} or any(n.endswith(".py") for n in lower):
        types.append("python")
    if "cargo.toml" in lower:
        types.append("rust")
    if "pom.xml" in lower:
        types.append("maven")
    if lower & {"build.gradle", "build.gradle.kts", "settings.gradle", "settings.gradle.kts"}:
        types.append("gradle")
    if any(n.endswith((".csproj", ".sln", ".fsproj", ".vbproj")) for n in lower):
        types.append("dotnet")
    if "go.mod" in lower:
        types.append("go")
    return types


def _uses_next(top: str) -> bool:
    if any(n.startswith("next.config.") for n in os.listdir(top)):
        return True
    try:
        with open(os.path.join(top, "package.json"), encoding="utf-8", errors="replace") as f:
            return '"next"' in f.read()
    except OSError:
        return False


def _has_aeres_extensions(top: str) -> bool:
    """An extensions folder made by the Extensions panel: sub-folders with a manifest.json."""
    folder = os.path.join(top, "extensions")
    try:
        return any(os.path.isfile(os.path.join(folder, n, "manifest.json")) for n in os.listdir(folder))
    except OSError:
        return False


async def gitignore_suggestions(path: str) -> dict:
    """Rules worth adding to .gitignore, each with a reason. Rules already there (written any way) are left out.
    Folders that are already committed (dist/, build/, .vscode/...) are not suggested: the project keeps them on purpose."""
    top = (await _run_git("rev-parse --show-toplevel", path)).strip()
    tracked = [f for f in (await _run_git("ls-files -z", top)).split("\0") if f]
    untracked = [f for f in (await _run_git("ls-files --others --exclude-standard -z", top)).split("\0") if f]

    def is_tracked(folder: str) -> bool:
        return any(f == folder or f.startswith(folder + "/") for f in tracked)

    types = _project_types(top)
    candidates: list[tuple[str, str, str]] = [(r, "secret", d) for r, d in _SECRET_RULES]
    generated: list[tuple[str, str, bool]] = []  # rule, detail, only when not committed
    if "node" in types:
        generated += [("node_modules/", "Node.js packages, npm install brings them back", False),
                      ("npm-debug.log*", "npm log files", False),
                      ("dist/", "Build output", True), ("build/", "Build output", True)]
        if _uses_next(top):
            generated.append((".next/", "Next.js build output", False))
    if "python" in types:
        generated += [("venv/", "Python virtual environment", False), (".venv/", "Python virtual environment", False),
                      ("__pycache__/", "Python compiled files", False), ("*.pyc", "Python compiled files", False),
                      (".pytest_cache/", "pytest cache", False), ("*.egg-info/", "Python package build data", False),
                      ("dist/", "Build output", True), ("build/", "Build output", True)]
    if "rust" in types or "maven" in types:
        generated.append(("target/", "Rust or Maven build output", False))
    if "maven" in types or "gradle" in types:
        generated.append(("*.class", "Java compiled files", False))
    if "gradle" in types:
        generated += [(".gradle/", "Gradle cache", False), ("build/", "Gradle build output", True)]
    if "dotnet" in types:
        generated += [("bin/", ".NET build output", False), ("obj/", ".NET build output", False)]
    if "go" in types:
        generated += [("*.exe", "Compiled programs", False), ("*.test", "Go test programs", False), ("*.out", "Go coverage files", False)]
    # Generated folders that are really there and not committed, whatever the project type
    for folder in sorted({m.group(2) for f in untracked if (m := _BULKY_DIR.search(f"/{f}"))}):
        generated.append((folder + "/", "Folder made by a tool, it can be made again", False))
    for rule, detail, only_untracked in generated:
        if only_untracked and is_tracked(rule.strip("/")):
            continue
        candidates.append((rule, "generated", detail))
    candidates += [(r, "OS", d) for r, d in _OS_RULES]
    for folder, detail in ((".idea", "JetBrains editor settings"), (".vscode", "VS Code editor settings")):
        if not is_tracked(folder):
            candidates.append((folder + "/", "editor", detail))
    candidates.append((".aeres/", "editor", "Aeres IDE data for this project"))
    if _has_aeres_extensions(top) and not is_tracked("extensions"):
        candidates.append(("extensions/", "editor", "Extensions installed from the Extensions panel"))

    file = os.path.join(top, ".gitignore")
    current = ""
    if os.path.exists(file):
        with open(file, encoding="utf-8", errors="replace") as f:
            current = f.read()
    have = _existing_rules(current)
    rules, seen = [], set()
    for rule, reason, detail in candidates:
        key = _norm_rule(rule)
        if key in have or key in seen:
            continue
        seen.add(key)
        rules.append({"rule": rule, "reason": reason, "detail": detail})
    return {"top": top, "file": file, "current": current, "types": types, "rules": rules}


@router.get("/upload_check")
async def git_upload_check(path: str = Query(...)):
    """What "stage everything" would add that probably should stay private or local,
    and the .gitignore rules worth adding."""
    output = await _run_git("ls-files --others --cached --exclude-standard -z", path)
    files = [f for f in output.split("\0") if f]
    suggestion = await gitignore_suggestions(path)
    return {
        "total": len(files),
        "secrets": [f for f in files if _SECRET_FILE.search(f)],
        "bulky": sorted({m.group(0) for f in files if (m := _BULKY_DIR.search(f"/{f}"))}),
        "types": suggestion["types"],
        "suggestions": suggestion["rules"],
    }


@router.post("/add_ignores")
async def git_add_ignores(body: GitPathRequest):
    """Add the suggested rules to the end of .gitignore. Lines already there are never changed or removed."""
    suggestion = await gitignore_suggestions(body.path)
    missing = [r["rule"] for r in suggestion["rules"]]
    current = suggestion["current"]
    if missing:
        with open(suggestion["file"], "a", encoding="utf-8") as f:
            f.write(("\n" if current and not current.endswith("\n") else "") + "\n".join(missing) + "\n")
    return {"success": True, "added": missing}


@router.post("/create_branch")
async def git_create_branch(body: GitBranchRequest):
    try:
        if body.checkout:
            await _run_git(["checkout", "-b", body.name], body.path)
        else:
            await _run_git(["branch", "--", body.name], body.path)
        return {"success": True}
    except Exception as e:
        return {"success": False, "error": str(e) or repr(e)}


@router.post("/switch_branch")
async def git_switch_branch(body: GitBranchRequest):
    try:
        await _run_git(["checkout", body.name, "--"], body.path)
        return {"success": True}
    except Exception as e:
        return {"success": False, "error": str(e) or repr(e)}


@router.post("/stage")
async def git_stage(body: GitStageRequest):
    """Stage files for commit."""
    try:
        if body.files:
            await _run_git(["add", "-A", "--", *map(_pathspec, body.files)], body.path)
        else:
            await _run_git("add -A", body.path)
        return {"success": True}
    except Exception as e:
        return {"success": False, "error": str(e) or repr(e)}


@router.post("/unstage")
async def git_unstage(body: GitStageRequest):
    """Unstage files."""
    try:
        specs = [_pathspec(f) for f in body.files] or [":/"]
        try:
            await _run_git("rev-parse --verify HEAD", body.path)
        except RuntimeError:
            # Before the first commit there is nothing to reset to
            await _run_git(["rm", "--cached", "-r", "-q", "--", *specs], body.path)
        else:
            await _run_git(["reset", "-q", "HEAD", "--", *specs], body.path)
        return {"success": True}
    except Exception as e:
        return {"success": False, "error": str(e) or repr(e)}


@router.post("/commit")
async def git_commit(body: GitCommitRequest):
    """Commit staged changes."""
    try:
        args = ["commit"] + (["--amend"] if body.amend else [])
        args += ["-m", body.message] if body.message.strip() else ["--no-edit"]
        output = await _run_git(args, body.path)
        return {"success": True, "output": output}
    except Exception as e:
        return {"success": False, "error": str(e) or repr(e)}


class GitRemoteRequest(BaseModel):
    path: str
    url: str

@router.post("/push")
async def git_push(body: GitPushRequest):
    """Push commits to remote."""
    force = ["--force"] if body.force else []
    try:
        try:
            output = await _run_remote(["push", *force], body)
        except GitError:
            # Only a branch that follows nothing yet is pushed again with -u. A refused push of a
            # branch that follows a remote (for example one that is behind) must stay refused:
            # the old check also matched Git's hint "...your current branch is behind" and sent
            # the branch to origin instead (GIT-11).
            remote = None if await _has_upstream(body.path) else await _default_remote(body.path)
            if not remote:
                raise
            output = await _run_remote(["push", "-u", remote, "HEAD", *force], body)
        return {"success": True, "output": output}
    except Exception as e:
        error = str(e) or repr(e)
        if re.search("No configured push destination|does not appear to be a git repository", error):
            error = "NO_REMOTE"
        return {"success": False, "error": error}

async def _has_upstream(path: str) -> bool:
    try:
        await _run_git(["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"], path)
        return True
    except GitError:
        return False


async def _default_remote(path: str) -> str | None:
    """origin, or the only remote there is. None when there is none, or several without origin."""
    remotes = (await _run_git(["remote"], path)).split()
    if "origin" in remotes:
        return "origin"
    return remotes[0] if len(remotes) == 1 else None


@router.post("/add_remote")
async def git_add_remote(body: GitRemoteRequest):
    """Add a git remote."""
    try:
        await _run_git(["remote", "add", "origin", "--", body.url], body.path)
        return {"success": True}
    except Exception as e:
        return {"success": False, "error": str(e) or repr(e)}


@router.post("/pull")
async def git_pull(body: GitLogin):
    """Pull changes from remote."""
    try:
        return {"success": True, "output": await _run_remote(["pull"], body)}
    except Exception as e:
        return {"success": False, "error": str(e) or repr(e)}

@router.post("/fetch")
async def git_fetch(body: GitLogin):
    """Fetch changes from remote."""
    try:
        return {"success": True, "output": await _run_remote(["fetch"], body)}
    except Exception as e:
        return {"success": False, "error": str(e) or repr(e)}


@router.post("/resolve")
async def git_resolve(body: GitResolveRequest):
    """Finish one conflicted file: keep one side, or stage it as it is now."""
    spec = _pathspec(body.file)
    try:
        if body.side == "done":
            top = (await _run_git(["rev-parse", "--show-toplevel"], body.path)).strip()
            file = os.path.join(top, body.file)
            if os.path.isfile(file):
                with open(file, encoding="utf-8", errors="replace") as f:
                    if re.search(r"^(<{7}|>{7})( |$)", f.read(), re.MULTILINE):
                        return {"success": False, "error": f"{body.file} still has conflicts. Look for <<<<<<< in the file."}
        else:
            try:
                await _run_git(["checkout", f"--{body.side}", "--", spec], body.path)
            except GitError as e:
                if "does not have" not in str(e):
                    raise
                # This side deleted the file
                await _run_git(["rm", "-q", "-f", "--", spec], body.path)
                return {"success": True}
        await _run_git(["add", "-A", "--", spec], body.path)
        return {"success": True}
    except Exception as e:
        return {"success": False, "error": str(e) or repr(e)}


@router.post("/merge_abort")
async def git_merge_abort(body: GitPathRequest):
    try:
        await _run_git(["merge", "--abort"], body.path)
        return {"success": True}
    except Exception as e:
        return {"success": False, "error": str(e) or repr(e)}


@router.post("/stash")
async def git_stash(body: GitPathRequest):
    """Stash current changes."""
    try:
        output = await _run_git("stash", body.path)
        return {"success": True, "output": output}
    except Exception as e:
        return {"success": False, "error": str(e) or repr(e)}


@router.post("/stash_pop")
async def git_stash_pop(body: GitPathRequest):
    """Pop stashed changes."""
    try:
        output = await _run_git("stash pop", body.path)
        return {"success": True, "output": output}
    except Exception as e:
        return {"success": False, "error": str(e) or repr(e)}


@router.post("/discard")
async def git_discard(body: GitDiscardRequest):
    """Discard unstaged changes for a file."""
    try:
        await _run_git(["checkout", "--", _pathspec(body.file)], body.path)
        return {"success": True}
    except Exception as e:
        return {"success": False, "error": str(e) or repr(e)}

class GitConfigRequest(BaseModel):
    path: str
    name: str
    email: str

@router.post("/config")
async def git_config(body: GitConfigRequest):
    """Set local repository git config (name and email)."""
    try:
        await _run_git(["config", "user.name", body.name], body.path)
        await _run_git(["config", "user.email", body.email], body.path)
        return {"success": True}
    except Exception as e:
        return {"success": False, "error": str(e)}
