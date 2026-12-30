"""Running git on a project that may come from someone else.

The settings inside a project's .git folder can name programs that git starts by itself:
a filter on `git status`, a diff tool on `git diff`, hooks on `git commit` and more.
Until the user trusts the folder, those settings are switched off for every command.
"""

from __future__ import annotations

import contextvars
import os
import re
import shutil
import subprocess
import sys

# Set per request from the X-Aeres-Trusted header (see endpoints/git.py). Unknown means not trusted.
folder_trusted: contextvars.ContextVar[bool] = contextvars.ContextVar("folder_trusted", default=False)

# Always on: these only ever start programs, and the IDE never needs that from them.
ALWAYS = ["-c", "core.fsmonitor=false", "-c", "protocol.ext.allow=never"]

# Commands that show a diff: never through a diff tool or a converter named by the project
_NO_DIFF_PROGRAMS = {
    "diff": ["--no-ext-diff", "--no-textconv"],
    "show": ["--no-ext-diff", "--no-textconv"],
    "log": ["--no-ext-diff", "--no-textconv"],
    "blame": ["--no-textconv"],
}

# Settings of the project's own config that start a program, and what they become without trust.
# An empty value switches a filter or a merge driver off (checked with git 2.52).
_PROGRAM_SETTINGS = [
    (re.compile(r"^filter\.(.+)\.(clean|smudge|process)$", re.I), ""),
    (re.compile(r"^merge\.(.+)\.driver$", re.I), ""),
    (re.compile(r"^diff\.(.+)\.(command|textconv)$", re.I), ""),
    (re.compile(r"^remote\.(.+)\.uploadpack$", re.I), "git-upload-pack"),
    (re.compile(r"^remote\.(.+)\.receivepack$", re.I), "git-receive-pack"),
    (re.compile(r"^core\.sshcommand$", re.I), "ssh"),
    (re.compile(r"^core\.(askpass|gitproxy|editor|pager)$", re.I), ""),
    (re.compile(r"^sequence\.editor$", re.I), ""),
    (re.compile(r"^credential\.(.+\.)?helper$", re.I), ""),
]
_NO_HOOKS = os.path.join(os.path.dirname(os.path.abspath(__file__)), "no-hooks-here")
UNTRUSTED_FIXED = [
    "-c", f"core.hooksPath={_NO_HOOKS}",  # a folder without hooks
    "-c", "log.showSignature=false", "-c", "commit.gpgSign=false", "-c", "tag.gpgSign=false",
    "-c", "diff.external=",
]


def find_git() -> str:
    git_exe = shutil.which("git")
    if git_exe:
        return git_exe
    for candidate in [
        r"C:\Program Files\Git\cmd\git.exe",
        r"C:\Program Files (x86)\Git\cmd\git.exe",
        os.path.expanduser(r"~\AppData\Local\Programs\Git\cmd\git.exe"),
    ]:
        if os.path.isfile(candidate):
            return candidate
    return "git"


def git_env(extra: dict | None = None) -> dict:
    env = os.environ.copy()
    env["GIT_TERMINAL_PROMPT"] = "0"
    env.update(extra or {})
    if sys.platform == "win32":  # credential helpers live next to git.exe
        pf = os.environ.get("ProgramFiles", r"C:\Program Files")
        env["PATH"] = os.pathsep.join([os.path.join(pf, "Git", "cmd"), os.path.join(pf, "Git", "bin"), env.get("PATH", "")])
    return env


def _run(cmd: list[str], cwd: str, env: dict | None = None, timeout: float | None = None) -> subprocess.CompletedProcess:
    return subprocess.run(
        cmd, cwd=cwd, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        env=env or git_env(), timeout=timeout,
        creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
    )


def project_overrides(cwd: str, git_exe: str | None = None) -> list[str]:
    """`-c` options that switch off every program the project's own config names."""
    git_exe = git_exe or find_git()
    out = []
    try:
        listed = _run([git_exe, *ALWAYS, "config", "--show-scope", "-z", "--get-regexp", "."], cwd, timeout=20)
    except (OSError, subprocess.TimeoutExpired):
        return UNTRUSTED_FIXED
    # -z: each entry is "scope\0name\nvalue\0"
    fields = listed.stdout.decode("utf-8", errors="replace").split("\0")
    for scope, entry in zip(fields[::2], fields[1::2]):
        if scope not in ("local", "worktree"):
            continue  # the user's own settings (git-lfs, their editor...) stay
        name = entry.split("\n", 1)[0]
        for pattern, safe in _PROGRAM_SETTINGS:
            if pattern.match(name):
                out += ["-c", f"{name}={safe}"]
                break
    return UNTRUSTED_FIXED + out


def build_command(args: list[str], cwd: str, trusted: bool | None = None, git_exe: str | None = None) -> list[str]:
    """The full command line for `git <args>` in cwd."""
    git_exe = git_exe or find_git()
    trusted = folder_trusted.get() if trusted is None else trusted
    args = list(args)
    # Find the subcommand: skip leading "-c name=value" pairs given by the caller
    i = 0
    while i < len(args) and args[i] == "-c":
        i += 2
    if i < len(args) and args[i] in _NO_DIFF_PROGRAMS:
        args[i + 1:i + 1] = _NO_DIFF_PROGRAMS[args[i]]
    guard = [] if trusted else project_overrides(cwd, git_exe)
    return [git_exe, *ALWAYS, *guard, *args]


def run_git_sync(args: list[str], cwd: str, extra_env: dict | None = None, trusted: bool | None = None,
                 timeout: float | None = None) -> subprocess.CompletedProcess:
    return _run(build_command(args, cwd, trusted), cwd, git_env(extra_env), timeout)
