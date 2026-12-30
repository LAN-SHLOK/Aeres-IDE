"""The monthly scan of migration guides, without the internet."""

import time

import pytest

from app.agents.orchestrator import _guides_for
from app.scrapers import cron_scraper, doc_crawler
from app.scrapers.doc_crawler import extract_blocks, find_link, keep_upgrade_notes
from app.scrapers.text_processor import chunk_for_vectorization

GUIDE = "<html><main><h1>Upgrade</h1>" + "<p>oldCall was removed, use newCall instead.</p><p>Unrelated text.</p>" + "".join(
    f"<p>Option {i} is deprecated and will go away.</p>" for i in range(9)) + "</main></html>"


@pytest.fixture
def scan(monkeypatch, tmp_path):
    pages, stored = {"https://a/": GUIDE, "https://b/": GUIDE}, {}

    async def fetch(url):
        if url not in pages:
            raise ConnectionError("no answer")
        return pages[url]

    monkeypatch.setattr(cron_scraper, "STATE_FILE", str(tmp_path / "state.json"))
    monkeypatch.setattr(cron_scraper, "DOC_TARGETS", [{"name": "a", "url": "https://a/"}, {"name": "b", "url": "https://b/"}])
    monkeypatch.setattr(cron_scraper, "fetch_page", fetch)
    monkeypatch.setattr(cron_scraper, "store_migration_context", lambda chunks, url, name: stored.__setitem__(name, chunks))
    return pages, stored


def guides():
    return {g["name"]: g for g in cron_scraper.scan_status()["guides"]}


def test_only_guides_that_worked_count_as_done(scan, monkeypatch):
    pages, stored = scan
    page_b = pages.pop("https://b/")
    cron_scraper.run_scan()
    assert list(stored) == ["a"] and "Unrelated" not in "".join(stored["a"])
    assert guides()["a"]["updated"] and guides()["b"]["error"] == "no answer" and not guides()["b"]["updated"]

    # The next day only the failed one is read again
    pages["https://b/"] = page_b
    stored.clear()
    now = time.time()
    monkeypatch.setattr(cron_scraper.time, "time", lambda: now + cron_scraper.DAY)
    cron_scraper.run_scan()
    assert list(stored) == ["b"] and not guides()["b"]["error"]

    # A month later all are read again, and a failure keeps the older copy
    pages.clear()
    monkeypatch.setattr(cron_scraper.time, "time", lambda: now + 40 * cron_scraper.DAY)
    cron_scraper.run_scan()
    assert guides()["a"]["updated"] and guides()["a"]["error"]


def test_packages_of_the_project_are_read_too(scan):
    pages, stored = scan
    pages[f"{cron_scraper.RAW}/o/pkg/HEAD/CHANGELOG.md"] = "# 2.0\n" + "- `x` was removed, use `y` instead\n" * 9
    cron_scraper.remember_packages({"pkg": "o/pkg"})
    cron_scraper.run_scan()
    assert "`x` was removed" in "".join(stored["pkg"]) and guides()["pkg"]["fromProject"]


async def test_links_in_html_and_markdown(monkeypatch):
    for page in ('<html><a href="/up/version-9">x</a></html>', "- [Version 9](/up/version-9)"):
        async def fetch(url):
            return page
        monkeypatch.setattr(doc_crawler, "fetch_page", fetch)
        assert await find_link("https://x.org/docs", r"version-\d+") == "https://x.org/up/version-9"


def test_code_follows_its_explanation():
    blocks = extract_blocks("<html><body><nav>Menu deprecated</nav><h2>Root</h2><p>render was replaced by createRoot</p>"
                            "<pre>createRoot(el)</pre><p>Nice.</p></body></html>")
    assert keep_upgrade_notes(blocks) == "## Root\nrender was replaced by createRoot\n```\ncreateRoot(el)\n```"


def test_chunks_keep_versions_and_headings():
    text = "## React 18.2.0\n" + "\n".join(f"Line {i}: use ReactDOM.createRoot since 18.2.0." for i in range(40)) + "\n" + "word. " * 300
    chunks = chunk_for_vectorization(text)
    assert all(c.startswith("## React 18.2.0") and len(c) < 700 for c in chunks)
    assert all(f"Line {i}: use ReactDOM.createRoot since 18.2.0." in "\n".join(chunks) for i in range(40))
    assert chunk_for_vectorization("# def\n```\n# comment\nx\n```")[0].count("# comment") == 1
    assert chunk_for_vectorization("  \n") == []


def test_rules_only_search_their_own_guide():
    assert _guides_for("next.js image legacy") == ["next"] and _guides_for("django url to path") == ["django"]
    assert _guides_for("migrate from request") == [] and _guides_for("") == []
