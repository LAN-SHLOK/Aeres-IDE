import os
import shutil
from pathlib import Path

from fastapi import APIRouter
from pydantic import BaseModel


router = APIRouter()

SKIP = {"node_modules", ".git", "dist", "build", "target", "site-packages"}


class EnvScanRequest(BaseModel):
    root_path: str


def _python_in(folder: Path) -> Path | None:
    if not (folder / "pyvenv.cfg").is_file():
        return None
    python = folder / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
    return python if python.exists() else None


@router.post("/scan")
def scan_env(req: EnvScanRequest):
    """Python environments of the project (its folder and two levels below), then the one of the computer."""
    root = Path(req.root_path)
    found = {}
    level = [root] if root.is_dir() else []
    for _ in range(3):
        below = []
        for folder in level:
            try:
                children = [c for c in folder.iterdir() if c.is_dir() and c.name not in SKIP]
            except OSError:
                continue
            for child in children:
                python = _python_in(child)
                if python:
                    found[str(python)] = f"Python ({child.relative_to(root).as_posix()})"
                elif not child.name.startswith("."):
                    below.append(child)
        level = below[:200]
    system = shutil.which("python") or shutil.which("python3")
    # This Windows file only opens the Microsoft Store
    if system and not ("WindowsApps" in system and os.path.getsize(system) == 0):
        found.setdefault(system, "Python (System)")
    return [{"id": path, "name": name, "type": "python", "path": path} for path, name in found.items()]
