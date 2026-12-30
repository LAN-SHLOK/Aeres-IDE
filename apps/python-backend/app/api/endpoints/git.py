"""Git endpoints for the AERES-IDE backend."""

from __future__ import annotations

import asyncio
import os
import re
import shlex
from typing import Literal

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel


router = APIRouter()


class GitError(RuntimeError):
    """Git said no. The text is what Git printed."""


async def _run_git(args: str | list[str], cwd: str, extra_env: dict | None = None) -> str:
    """Run a git command and return stdout. Pass a list when an argument comes from the user."""
    import subprocess
    import shlex
    import shutil
    import asyncio
    import os
    import sys

    parsed_args = shlex.split(args, posix=True) if isinstance(args, str) else args

    # Locate git executable — handles Windows PATH issues
    git_exe = shutil.which("git")
    if not git_exe:
        # Common Windows install paths
        for candidate in [
            r"C:\Program Files\Git\cmd\git.exe",
            r"C:\Program Files (x86)\Git\cmd\git.exe",
            os.path.expanduser(r"~\AppData\Local\Programs\Git\cmd\git.exe"),
        ]:
            if os.path.isfile(candidate):
                git_exe = candidate
                break
    if not git_exe:
        git_exe = "git"  # Last resort — let the OS try

    # fsmonitor: a downloaded project could name a program there, and "git status" would start it
    cmd = [git_exe, "-c", "core.fsmonitor=false"] + parsed_args

    def sync_run():
        env = os.environ.copy()
        env["GIT_TERMINAL_PROMPT"] = "0"
        env.update(extra_env or {})
        
        # Ensure common git paths are in PATH for credential helpers
        extra_paths = []
        if sys.platform == "win32":
            pf = os.environ.get("ProgramFiles", r"C:\Program Files")
            extra_paths.append(os.path.join(pf, "Git", "cmd"))
            extra_paths.append(os.path.join(pf, "Git", "bin"))
        if extra_paths:
            env["PATH"] = os.pathsep.join(extra_paths) + os.pathsep + env.get("PATH", "")

        return subprocess.run(
            cmd,
            cwd=cwd,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            env=env,
        )

    loop = asyncio.get_event_loop()
    proc = await loop.run_in_executor(None, sync_run)
    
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
    output = await _run_git(f'log -n {n} --pretty=format:"%h|%s|%an|%ar"', path)
    logs = []
    for line in output.splitlines():
        parts = line.split("|", 3)
        if len(parts) == 4:
            logs.append({"hash": parts[0], "message": parts[1], "author": parts[2], "date": parts[3]})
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
_DEFAULT_IGNORES = [".env", ".env.*", "!.env.example", "*.pem", "*.key", "node_modules/", "venv/", ".venv/", "__pycache__/", ".next/", "dist/", "build/", ".aeres/"]


@router.get("/upload_check")
async def git_upload_check(path: str = Query(...)):
    """What "stage everything" would add that probably should stay private or local."""
    output = await _run_git("ls-files --others --cached --exclude-standard -z", path)
    files = [f for f in output.split("\0") if f]
    return {
        "total": len(files),
        "secrets": [f for f in files if _SECRET_FILE.search(f)],
        "bulky": sorted({m.group(0) for f in files if (m := _BULKY_DIR.search(f"/{f}"))}),
    }


@router.post("/add_ignores")
async def git_add_ignores(body: GitPathRequest):
    """Add the usual private and generated files to .gitignore, keeping what is already there."""
    top = (await _run_git("rev-parse --show-toplevel", body.path)).strip()
    file = os.path.join(top, ".gitignore")
    current = ""
    if os.path.exists(file):
        with open(file, encoding="utf-8", errors="replace") as f:
            current = f.read()
    missing = [rule for rule in _DEFAULT_IGNORES if rule not in current.splitlines()]
    if missing:
        with open(file, "a", encoding="utf-8") as f:
            f.write(("\n" if current and not current.endswith("\n") else "") + "\n".join(missing) + "\n")
    return {"success": True}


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
        except GitError as e:
            if not re.search("No configured push destination|has no upstream branch|current branch", str(e)):
                raise
            output = await _run_remote(["push", "-u", "origin", "HEAD", *force], body)
        return {"success": True, "output": output}
    except Exception as e:
        error = str(e) or repr(e)
        if re.search("No configured push destination|does not appear to be a git repository", error):
            error = "NO_REMOTE"
        return {"success": False, "error": error}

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
