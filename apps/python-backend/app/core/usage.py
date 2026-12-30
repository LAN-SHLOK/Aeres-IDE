"""How much AI each profile used, per day and per model, and how close it is to a limit.

Everything is kept in one small JSON file in the user data folder. Calls are added up per day,
provider and model (not stored one by one), and only the last 90 days are kept. The newest
rate-limit numbers that a provider sent in its headers are kept too, and the limits the user set.

A profile is the signed-in email that the app sends in the x-aeres-profile header, else "local".
"""

from __future__ import annotations

import json
import os
import re
import tempfile
import threading
import time
from contextvars import ContextVar
from datetime import datetime, timedelta
from typing import Any, Mapping, Optional

from app.core import config

KEEP_DAYS = 90
NEAR = 80       # percent
REACHED = 100   # percent
FRESH = 120     # seconds a provider's numbers count as current when they give no reset time

_lock = threading.Lock()
_profile: ContextVar[str] = ContextVar("aeres_profile", default="local")

_RATE_HEADERS = {
    "x-ratelimit-limit-requests": "limit_requests",
    "x-ratelimit-remaining-requests": "remaining_requests",
    "x-ratelimit-limit-tokens": "limit_tokens",
    "x-ratelimit-remaining-tokens": "remaining_tokens",
    "x-ratelimit-reset-requests": "reset_requests",
    "x-ratelimit-reset-tokens": "reset_tokens",
}
_COUNTERS = ("prompt_tokens", "completion_tokens", "total_tokens", "estimated_tokens", "requests", "limit_hits", "used_up")


# ---------- profile ----------

def clean_profile(value: Optional[str]) -> str:
    value = (value or "").strip().lower()[:200]
    return value or "local"


def set_profile(value: Optional[str]) -> None:
    _profile.set(clean_profile(value))


def current_profile() -> str:
    return _profile.get()


# ---------- file ----------

def ledger_path() -> str:
    return os.path.join(config.user_data_dir, "usage.json")


def _empty() -> dict:
    return {"version": 1, "profiles": {}}


def _load() -> dict:
    path = ledger_path()
    try:
        with open(path, "r", encoding="utf-8") as f:
            data = json.load(f)
        if isinstance(data, dict) and isinstance(data.get("profiles"), dict):
            return data
    except FileNotFoundError:
        return _empty()
    except (OSError, ValueError):
        pass
    # Broken file: keep a copy to look at, and start again
    try:
        os.replace(path, path + ".bad")
    except OSError:
        pass
    return _empty()


def _save(data: dict) -> None:
    path = ledger_path()
    folder = os.path.dirname(path)
    os.makedirs(folder, exist_ok=True)
    fd, temp = tempfile.mkstemp(prefix=".usage-", suffix=".tmp", dir=folder)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(data, f, separators=(",", ":"))
            f.flush()
            os.fsync(f.fileno())
        os.replace(temp, path)
    except BaseException:
        try:
            os.remove(temp)
        except OSError:
            pass
        raise


def _profile_data(data: dict, profile: str) -> dict:
    entry = data["profiles"].setdefault(profile, {})
    for part in ("days", "limits", "snapshots"):
        if not isinstance(entry.get(part), dict):
            entry[part] = {}
    return entry


def _day(now: float) -> str:
    return datetime.fromtimestamp(now).date().isoformat()


def _prune(entry: dict, now: float) -> None:
    oldest = (datetime.fromtimestamp(now).date() - timedelta(days=KEEP_DAYS - 1)).isoformat()
    for day in [d for d in entry["days"] if d < oldest]:
        del entry["days"][day]


def _name(provider: str, model: str) -> str:
    return f"{provider}|{model}"


# ---------- headers ----------

def parse_reset(value: Any) -> Optional[float]:
    """Seconds from "2m59.56s", "7.66s", "1h2m", "450ms" or a plain number."""
    if value is None:
        return None
    text = str(value).strip()
    if not text:
        return None
    try:
        return float(text)
    except ValueError:
        pass
    parts = re.findall(r"([\d.]+)\s*(ms|h|m|s)", text)
    if not parts or "".join(n + u for n, u in parts) != text.replace(" ", ""):
        return None
    scale = {"h": 3600, "m": 60, "s": 1, "ms": 0.001}
    try:
        return sum(float(n) * scale[u] for n, u in parts)
    except ValueError:
        return None


def snapshot_from_headers(headers: Optional[Mapping], now: Optional[float] = None) -> Optional[dict]:
    """The rate-limit numbers in a Groq/OpenAI-style answer, or None when it has none."""
    if not headers:
        return None
    now = time.time() if now is None else now
    found = {}
    for header, field in _RATE_HEADERS.items():
        value = headers.get(header)
        if value is None:
            continue
        value = str(value).strip()
        if field.startswith("reset"):
            found[field] = value
            seconds = parse_reset(value)
            if seconds is not None:
                found[field + "_seconds"] = seconds
        elif re.fullmatch(r"\d+", value):
            found[field] = int(value)
    if not found:
        return None
    found["seen"] = now
    return found


# ---------- recording ----------

def record(provider: str, model: str, prompt_tokens: int = 0, completion_tokens: int = 0,
           total_tokens: Optional[int] = None, estimated: bool = False, requests: int = 1,
           limit_hit: bool = False, used_up_seconds: Optional[float] = None,
           headers: Optional[Mapping] = None, profile: Optional[str] = None,
           now: Optional[float] = None) -> None:
    """Add one call (or one limit hit) to today's numbers. Never raises: counting must not break a chat."""
    try:
        now = time.time() if now is None else now
        profile = clean_profile(profile) if profile is not None else current_profile()
        prompt_tokens, completion_tokens = int(prompt_tokens or 0), int(completion_tokens or 0)
        total = int(total_tokens) if total_tokens is not None else prompt_tokens + completion_tokens
        snapshot = snapshot_from_headers(headers, now)
        with _lock:
            data = _load()
            entry = _profile_data(data, profile)
            name = _name(provider or "AI", model or "")
            row = entry["days"].setdefault(_day(now), {}).setdefault(name, {"provider": provider or "AI", "model": model or ""})
            for counter in _COUNTERS:
                row.setdefault(counter, 0)
            row["prompt_tokens"] += prompt_tokens
            row["completion_tokens"] += completion_tokens
            row["total_tokens"] += total
            if estimated:
                row["estimated_tokens"] += total
            row["requests"] += requests
            if limit_hit:
                row["limit_hits"] += 1
            if used_up_seconds is not None:
                row["used_up"] += 1
                row["used_up_until"] = max(row.get("used_up_until", 0), now + used_up_seconds)
            if snapshot:
                entry["snapshots"][name] = {"provider": provider or "AI", "model": model or "", **snapshot}
            _prune(entry, now)
            _save(data)
    except Exception:  # pragma: no cover - a full disk must not stop the AI
        import logging
        logging.getLogger(__name__).warning("Could not record AI usage", exc_info=True)


def record_limit_hit(provider: str, model: str, used_up_seconds: Optional[float] = None,
                     headers: Optional[Mapping] = None, now: Optional[float] = None) -> None:
    record(provider, model, requests=0, total_tokens=0, limit_hit=True,
           used_up_seconds=used_up_seconds, headers=headers, now=now)


# ---------- limits ----------

def _limit_value(value) -> Optional[int]:
    try:
        value = int(value)
    except (TypeError, ValueError):
        return None
    return value if value > 0 else None


def set_limit(provider: str, model: str, daily_tokens=None, daily_requests=None,
              profile: Optional[str] = None) -> dict:
    profile = clean_profile(profile) if profile is not None else current_profile()
    limit = {"daily_tokens": _limit_value(daily_tokens), "daily_requests": _limit_value(daily_requests)}
    with _lock:
        data = _load()
        entry = _profile_data(data, profile)
        name = _name(provider, model)
        if limit["daily_tokens"] is None and limit["daily_requests"] is None:
            entry["limits"].pop(name, None)
        else:
            entry["limits"][name] = {"provider": provider, "model": model, **limit}
        _save(data)
    return limit


def clear_history(profile: Optional[str] = None) -> None:
    """Forget the numbers of this profile, but keep its limits."""
    profile = clean_profile(profile) if profile is not None else current_profile()
    with _lock:
        data = _load()
        entry = _profile_data(data, profile)
        entry["days"] = {}
        entry["snapshots"] = {}
        _save(data)


# ---------- reading ----------

def _snapshot_fresh(snapshot: dict, now: float) -> bool:
    window = max([FRESH] + [snapshot.get(k) or 0 for k in ("reset_requests_seconds", "reset_tokens_seconds")])
    return now - snapshot.get("seen", 0) <= window


def percent_used(today: dict, limit: Optional[dict], snapshot: Optional[dict], now: float) -> Optional[float]:
    """The user's own limits first; else what the provider said, if it is still current."""
    ratios = []
    if limit:
        if limit.get("daily_tokens"):
            ratios.append(today.get("total_tokens", 0) / limit["daily_tokens"])
        if limit.get("daily_requests"):
            ratios.append(today.get("requests", 0) / limit["daily_requests"])
    if not ratios and snapshot and _snapshot_fresh(snapshot, now):
        for kind in ("requests", "tokens"):
            total, left = snapshot.get(f"limit_{kind}"), snapshot.get(f"remaining_{kind}")
            if isinstance(total, int) and total > 0 and isinstance(left, int):
                ratios.append(max(0, total - left) / total)
    if not ratios:
        return None
    return round(max(ratios) * 100, 1)


def usage_state(percent: Optional[float], today: dict, now: float) -> str:
    if today.get("used_up") and today.get("used_up_until", 0) > now:
        return "reached"
    if percent is not None and percent >= REACHED:
        return "reached"
    if percent is not None and percent >= NEAR:
        return "near"
    return "ok"


def _public_snapshot(snapshot: Optional[dict]) -> Optional[dict]:
    if not snapshot:
        return None
    return {k: v for k, v in snapshot.items() if k not in ("provider", "model")}


def _today_by_model(entry: dict, now: float) -> list:
    today_rows = entry["days"].get(_day(now), {})
    names = list(dict.fromkeys([*today_rows, *entry["limits"]]))
    result = []
    for name in names:
        row = today_rows.get(name, {})
        info = row or entry["limits"].get(name) or {}
        provider, model = info.get("provider", name.split("|", 1)[0]), info.get("model", name.split("|", 1)[-1])
        limit = entry["limits"].get(name)
        limit_out = {"daily_tokens": (limit or {}).get("daily_tokens"), "daily_requests": (limit or {}).get("daily_requests")}
        snapshot = entry["snapshots"].get(name)
        percent = percent_used(row, limit, snapshot, now)
        result.append({
            "provider": provider,
            "model": model,
            "total_tokens": row.get("total_tokens", 0),
            "estimated_tokens": row.get("estimated_tokens", 0),
            "requests": row.get("requests", 0),
            "limit_hits": row.get("limit_hits", 0),
            "limit": limit_out,
            "provider_limit": _public_snapshot(snapshot),
            "percent_used": percent,
            "state": usage_state(percent, row, now),
        })
    return result


def summary(days: int = 30, profile: Optional[str] = None, now: Optional[float] = None) -> dict:
    now = time.time() if now is None else now
    profile = clean_profile(profile) if profile is not None else current_profile()
    days = max(1, min(KEEP_DAYS, int(days)))
    first = (datetime.fromtimestamp(now).date() - timedelta(days=days - 1)).isoformat()
    with _lock:
        data = _load()
    entry = _profile_data(data, profile)
    rows, totals = [], {}
    for day in sorted(d for d in entry["days"] if d >= first):
        for name, row in entry["days"][day].items():
            item = {"day": day, "provider": row.get("provider", ""), "model": row.get("model", "")}
            item.update({c: row.get(c, 0) for c in _COUNTERS if c != "used_up"})
            rows.append(item)
            total = totals.setdefault(name, {"provider": item["provider"], "model": item["model"],
                                              **{c: 0 for c in _COUNTERS if c != "used_up"}})
            for c in _COUNTERS:
                if c != "used_up":
                    total[c] += item[c]
    return {
        "profile": profile,
        "days": rows,
        "totals_by_model": sorted(totals.values(), key=lambda t: -t["total_tokens"]),
        "today_by_model": _today_by_model(entry, now),
    }


def state(profile: Optional[str] = None, now: Optional[float] = None) -> dict:
    """Small answer for polling: the worst state today and the models that are not ok."""
    now = time.time() if now is None else now
    profile = clean_profile(profile) if profile is not None else current_profile()
    with _lock:
        data = _load()
    today = _today_by_model(_profile_data(data, profile), now)
    order = {"ok": 0, "near": 1, "reached": 2}
    worst = max((m["state"] for m in today), key=order.get, default="ok")
    return {
        "profile": profile,
        "state": worst,
        "models": [{k: m[k] for k in ("provider", "model", "percent_used", "state", "total_tokens", "requests")}
                   for m in today if m["state"] != "ok"],
    }
