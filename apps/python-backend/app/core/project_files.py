"""Lists the files the user wrote in a project, without libraries and build output."""

import os
import subprocess
from typing import Iterable, List

SKIP_DIRS = {".git", "node_modules", "venv", ".venv", "__pycache__", ".next", "dist", "build", "target", ".aeres"}


def _all_files(root_path: str) -> Iterable[str]:
    try:
        # Git also leaves out everything in .gitignore
        result = subprocess.run(
            ["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
            cwd=root_path, capture_output=True, timeout=20, stdin=subprocess.DEVNULL,
            creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
        )
        if result.returncode == 0 and result.stdout:
            yield from dict.fromkeys(result.stdout.decode("utf-8", errors="replace").split("\0"))
            return
    except (OSError, subprocess.TimeoutExpired):
        pass
    for folder, dirs, names in os.walk(root_path):
        dirs[:] = sorted(d for d in dirs if d not in SKIP_DIRS)
        for name in names:
            yield os.path.relpath(os.path.join(folder, name), root_path).replace("\\", "/")


def project_files(root_path: str, extensions: tuple, limit: int) -> List[str]:
    """Relative paths with forward slashes."""
    found = []
    for path in _all_files(root_path):
        if len(found) >= limit:
            break
        if path.lower().endswith(extensions) and not SKIP_DIRS.intersection(path.split("/")[:-1]):
            if os.path.isfile(os.path.join(root_path, path)):
                found.append(path)
    return found
