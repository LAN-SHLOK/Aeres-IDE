import asyncio
import os

import httpx
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from app.agents.dep_scanner import github_repo, fetch_release_notes, fingerprint, scan_project
from app.core.models import DepScanRequest
from app.scrapers.cron_scraper import remember_packages, scan_status, start_scan_now

router = APIRouter()


class NotesRequest(BaseModel):
    repo_url: str = ""
    current: str = ""
    latest: str = ""
    name: str


def _check_folder(path: str) -> None:
    if not os.path.isdir(path):
        raise HTTPException(status_code=400, detail="Open a project folder first")


@router.post("/scan")
async def scan_deps(body: DepScanRequest):
    """Check all packages of the project and its subfolders."""
    _check_folder(body.root_path)
    result = await scan_project(body.root_path)
    # The monthly scan also reads the change notes of packages that need an update
    remember_packages({d["name"]: github_repo(d["repoUrl"]) for d in result["npm"] + result["pypi"]
                       if d["status"] in ("critical", "abandoned", "outdated") and d.get("repoUrl")})
    return result


@router.post("/fingerprint")
async def get_fingerprint(body: DepScanRequest):
    """Tells the UI whether a new scan is needed after files changed."""
    _check_folder(body.root_path)
    return {"fingerprint": await asyncio.to_thread(fingerprint, body.root_path)}


@router.post("/notes")
async def get_notes(body: NotesRequest):
    async with httpx.AsyncClient(timeout=10, follow_redirects=True) as client:
        return await fetch_release_notes(client, body.repo_url, body.current, body.latest, body.name)


@router.get("/docs-scan")
async def docs_scan_status():
    return await asyncio.to_thread(scan_status)


@router.post("/docs-scan")
async def docs_scan_now():
    start_scan_now()
    return {"started": True}
