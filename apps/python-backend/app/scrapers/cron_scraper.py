"""Keeps the migration guides up to date. Checks every day, reads each guide once a month."""

import asyncio
import json
import logging
import os
import threading
import time

from apscheduler.schedulers.background import BackgroundScheduler

from app.core.config import user_config_dir
from app.rag_engine.vector_db import store_migration_context
from app.scrapers.doc_crawler import find_link, fetch_page, keep_upgrade_notes, to_blocks
from app.scrapers.doc_targets import CHANGE_FILES, DOC_TARGETS, RAW
from app.scrapers.text_processor import chunk_for_vectorization

logger = logging.getLogger(__name__)

STATE_FILE = os.path.join(user_config_dir, "docs_scan.json")
DAY = 24 * 3600
MONTH = 30 * DAY
SHORTEST_GUIDE = 200     # characters; less is a menu or an error page
MAX_PROJECT_PACKAGES = 60

_running = threading.Lock()
_state_lock = threading.Lock()
_progress = {"done": 0, "total": 0}


def _load() -> dict:
    try:
        with open(STATE_FILE, encoding="utf-8") as f:
            state = json.load(f)
    except (OSError, ValueError):
        state = {}
    state.setdefault("guides", {})    # name -> ok (time), tried (time), url, chunks, error
    state.setdefault("packages", {})  # packages of the user's projects: name -> GitHub "owner/repo"
    return state


def _change(edit) -> None:
    """Change the saved state. Written to a second file first, so a crash cannot damage it."""
    with _state_lock:
        state = _load()
        edit(state)
        with open(STATE_FILE + ".tmp", "w", encoding="utf-8") as f:
            json.dump(state, f, indent=1)
        os.replace(STATE_FILE + ".tmp", STATE_FILE)


def _targets(state: dict) -> list:
    known = {t["name"].lower() for t in DOC_TARGETS}
    return DOC_TARGETS + [{"name": n, "repo": r} for n, r in state["packages"].items() if n.lower() not in known]


def remember_packages(packages: dict) -> None:
    """Also read the change notes of these packages. The newest projects count when there are many."""
    def edit(state):
        merged = {**{n: r for n, r in state["packages"].items() if n not in packages}, **packages}
        state["packages"] = dict(list(merged.items())[-MAX_PROJECT_PACKAGES:])
    if packages:
        _change(edit)


async def _read_guide(target: dict) -> tuple:
    """Returns (url, text). Raises when there is nothing useful."""
    if "repo" in target:
        for name in CHANGE_FILES:
            url = f"{RAW}/{target['repo']}/HEAD/{name}"
            try:
                text = keep_upgrade_notes(to_blocks(await fetch_page(url)), 6000)
            except Exception:
                continue
            if len(text) >= SHORTEST_GUIDE:
                return url, text
        raise LookupError("no change notes in the GitHub repository")
    url = target["url"]
    if "pattern" in target:
        url = await find_link(url, target["pattern"], target.get("last", False))
    text = keep_upgrade_notes(to_blocks(await fetch_page(url)))
    if len(text) < SHORTEST_GUIDE:
        raise LookupError("the page has no text about upgrading")
    return url, text


async def _update(targets: list) -> None:
    slots = asyncio.Semaphore(6)

    async def update_one(target):
        name, now = target["name"], time.time()
        async with slots:
            try:
                url, text = await asyncio.wait_for(_read_guide(target), 90)
                chunks = chunk_for_vectorization(text)
                store_migration_context(chunks, url, name)
                result = {"ok": now, "tried": now, "url": url, "chunks": len(chunks)}
            except Exception as e:
                # What was saved earlier stays in use
                error = "the website did not answer" if isinstance(e, asyncio.TimeoutError) else str(e).split("\n")[0][:200] or type(e).__name__
                logger.warning("[Docs] %s: %s", name, error)
                result = {**_load()["guides"].get(name, {}), "tried": now, "error": error}
        _change(lambda state: state["guides"].__setitem__(name, result))
        _progress["done"] += 1

    await asyncio.gather(*(update_one(t) for t in targets))


def run_scan(everything: bool = False) -> bool:
    """Read the guides that are due. Returns False when a scan is already running."""
    if not _running.acquire(blocking=False):
        return False
    try:
        state, now = _load(), time.time()

        def due(target):
            guide = state["guides"].get(target["name"], {})
            return now - guide.get("ok", 0) > MONTH and now - guide.get("tried", 0) > DAY / 2

        targets = [t for t in _targets(state) if everything or due(t)]
        _progress.update(done=0, total=len(targets))
        if targets:
            asyncio.run(_update(targets))
        return True
    except Exception:
        logger.exception("[Docs] The scan stopped")
        return True
    finally:
        _running.release()


def scan_status() -> dict:
    state = _load()
    guides = []
    for target in _targets(state):
        saved = state["guides"].get(target["name"], {})
        guides.append({"name": target["name"], "fromProject": "repo" in target, "updated": saved.get("ok"),
                       "url": saved.get("url"), "error": saved.get("error")})
    return {"running": _running.locked(), **_progress, "guides": guides,
            "ready": sum(1 for g in guides if g["updated"]),
            "lastScan": max((g.get("tried", 0) for g in state["guides"].values()), default=0) or None}


def start_scan_now() -> None:
    threading.Thread(target=run_scan, args=(True,), daemon=True).start()


def start_cron_scraper():
    scheduler = BackgroundScheduler(daemon=True)
    scheduler.add_job(run_scan)  # now
    scheduler.add_job(run_scan, "interval", days=1)
    scheduler.start()
