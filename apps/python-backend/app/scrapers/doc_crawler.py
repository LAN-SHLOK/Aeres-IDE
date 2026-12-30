"""Reads documentation pages and keeps the parts about upgrading."""

from __future__ import annotations

import asyncio
import re
import time
from typing import Dict, List, Optional
from urllib.parse import urljoin, urlparse
from urllib.robotparser import RobotFileParser

import httpx
from bs4 import BeautifulSoup

USER_AGENT = "AgenticIDE/1.0"
SECONDS_BETWEEN_REQUESTS = 1.0  # to the same website
BLOCKS = ["h1", "h2", "h3", "h4", "h5", "p", "li", "pre", "td", "dt", "dd"]

_robots: Dict[str, Optional[RobotFileParser]] = {}
_next_request: Dict[str, float] = {}


async def _get(url: str) -> httpx.Response:
    site = urlparse(url).netloc
    now = time.monotonic()
    start = max(now, _next_request.get(site, 0))
    _next_request[site] = start + SECONDS_BETWEEN_REQUESTS
    await asyncio.sleep(start - now)
    async with httpx.AsyncClient(timeout=30, headers={"User-Agent": USER_AGENT}, follow_redirects=True) as client:
        return await client.get(url)


async def can_fetch(url: str) -> bool:
    """Follow the website's robots.txt. A website without one allows everything."""
    parts = urlparse(url)
    base = f"{parts.scheme}://{parts.netloc}"
    if base not in _robots:
        response = await _get(f"{base}/robots.txt")
        rules = None
        if response.status_code == 200:
            rules = RobotFileParser()
            rules.parse(response.text.splitlines())
        _robots[base] = rules
    return _robots[base] is None or _robots[base].can_fetch(USER_AGENT, url)


async def fetch_page(url: str) -> str:
    """The page as text. Raises an exception that says what went wrong."""
    if not await can_fetch(url):
        raise PermissionError("the website does not allow automatic reading")
    response = await _get(url)
    response.raise_for_status()
    return response.text


async def find_link(url: str, pattern: str, last: bool = False) -> str:
    """The first link on the page that matches, or the last one on pages that list the newest version last."""
    page = await fetch_page(url)
    # Some websites send Markdown to programs
    links = [a["href"] for a in BeautifulSoup(page, "html.parser").find_all("a", href=True)] + re.findall(r"\]\(([^)\s]+)", page)
    for href in reversed(links) if last else links:
        link = urljoin(url, href).split("#")[0]
        if re.search(pattern, link):
            return link
    raise LookupError("the page has no link to a guide")


def extract_blocks(html: str) -> List[str]:
    """Headings (starting with #), paragraphs and code (inside ```), in page order."""
    soup = BeautifulSoup(html, "html.parser")
    for tag in soup.find_all(["nav", "header", "footer", "script", "style", "aside", "svg", "button"]):
        # Some websites put the article title inside <header>
        if tag.name != "header" or not tag.find("h1"):
            tag.decompose()
    body = soup.find("article") or soup.find("main") or soup.find(attrs={"role": "main"}) or soup.body or soup
    blocks = []
    for element in body.find_all(BLOCKS):
        if element.find(BLOCKS) or element.find_parent("pre"):
            continue  # its parts come separately
        if element.name == "pre":
            text = element.get_text().strip("\n")
            text = text and f"```\n{text}\n```"
        else:
            text = re.sub(r"\s+", " ", element.get_text().replace("\u200b", "")).strip()
            if text and element.name[0] == "h":
                text = "#" * int(element.name[1]) + " " + text
        if text and (not blocks or blocks[-1] != text):
            blocks.append(text)
    return blocks


def split_markdown(text: str) -> List[str]:
    parts = re.split(r"(```.*?```)", text, flags=re.S)
    blocks = []
    for part in parts:
        if part.startswith("```"):
            blocks.append(part)
        else:
            blocks += [line.strip() for line in part.split("\n") if line.strip()]
    return blocks


def to_blocks(page: str) -> List[str]:
    return extract_blocks(page) if re.search(r"<(html|body|!doctype)", page[:2000], re.I) else split_markdown(page)


_ABOUT_UPGRADES = re.compile(
    r"deprecat|replaced (by|with)|instead|migrat|no longer|removed|renamed|breaking|upgrad|dropped support", re.I)


def keep_upgrade_notes(blocks: List[str], max_chars: int = 15000) -> str:
    """Blocks about changes, each with its heading and the code example that follows."""
    kept, heading, size = [], "", 0
    for i, block in enumerate(blocks):
        if block.startswith("#"):
            heading = block
        follows = i > 0 and block.startswith("```") and kept and kept[-1] == blocks[i - 1]
        if not follows and (block.startswith("```") or not _ABOUT_UPGRADES.search(block)):
            continue
        if heading and heading != block and heading not in kept[-15:]:
            kept.append(heading)
        kept.append(block[:1500])
        size += len(kept[-1])
        if size > max_chars:
            break
    return "\n".join(kept)


async def crawl_and_extract(url: str) -> str:
    """The whole text of a page, for documents that the user adds."""
    return "\n".join(to_blocks(await fetch_page(url)))
