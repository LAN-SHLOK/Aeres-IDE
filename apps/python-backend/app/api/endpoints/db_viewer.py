"""
Database Viewer API — Allows the IDE frontend to introspect local SQLite databases.
The endpoints are plain functions: FastAPI runs them in worker threads, so a long query
does not stop the rest of the backend.
"""

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel
import math
import sqlite3
import os
import time
from urllib.parse import quote

router = APIRouter()


class DbInfoRequest(BaseModel):
    path: str


class DbTableRequest(BaseModel):
    path: str
    table: str
    limit: int = 200
    offset: int = 0


def _name(table: str) -> str:
    return '"' + table.replace('"', '""') + '"'


QUERY_SECONDS = 10  # a slow query is stopped instead of blocking the backend (FEAT-16)


def _value(v):
    """Pictures and other binary values cannot be sent as text, nor can infinite numbers (FEAT-19)."""
    if isinstance(v, bytes):
        return f"<{len(v)} bytes>"
    if isinstance(v, float) and not math.isfinite(v):
        return "NaN" if math.isnan(v) else ("Infinity" if v > 0 else "-Infinity")
    return v


def _row(values) -> dict:
    return {k: _value(v) for k, v in values}


def _unique(names: list[str]) -> list[str]:
    """SELECT a.id, b.id gives two columns named id; the second one would replace the first (FEAT-19)."""
    used: set[str] = set()
    out = []
    for name in names:
        candidate, n = name, 1
        while candidate in used:
            n += 1
            candidate = f"{name} ({n})"
        used.add(candidate)
        out.append(candidate)
    return out


def _stop_after(conn: sqlite3.Connection) -> None:
    deadline = time.monotonic() + QUERY_SECONDS
    # Called every few thousand steps of SQLite; a true result interrupts the query
    conn.set_progress_handler(lambda: time.monotonic() > deadline, 10_000)


def _sql_error(exc: sqlite3.DatabaseError) -> HTTPException:
    if "interrupted" in str(exc):
        # Not 408: browsers silently resend a request that gets 408 on a reused
        # connection, which would run the slow query again and again.
        return HTTPException(status_code=400, detail=f"The query took longer than {QUERY_SECONDS} seconds and was stopped.")
    return HTTPException(status_code=400, detail=str(exc))


def _connect(path: str) -> sqlite3.Connection:
    """Safely open a read-only connection to a local SQLite file."""
    if not os.path.isfile(path):
        raise HTTPException(status_code=404, detail=f"Database file not found: {path}")
    try:
        # Open in read-only mode via URI to prevent accidental writes
        # quote(): characters such as # and ? have a meaning in an address
        address = quote(os.path.abspath(path).replace("\\", "/"), safe="/:")
        conn = sqlite3.connect(f"file://{'' if address.startswith('/') else '/'}{address}?mode=ro", uri=True)
        conn.row_factory = sqlite3.Row
        _stop_after(conn)
        return conn
    except sqlite3.DatabaseError as exc:
        raise HTTPException(status_code=400, detail=f"Cannot open database: {exc}")


@router.post("/info")
def db_info(req: DbInfoRequest):
    """Return every table name and its row count inside the given SQLite file."""
    conn = _connect(req.path)
    try:
        cursor = conn.cursor()
        cursor.execute(
            "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name"
        )
        tables = []
        for row in cursor.fetchall():
            name = row["name"]
            try:
                count = conn.execute(f'SELECT COUNT(*) FROM {_name(name)}').fetchone()[0]
            except Exception:
                count = -1
            tables.append({"name": name, "row_count": count})

        # Also grab views
        cursor.execute(
            "SELECT name FROM sqlite_master WHERE type='view' ORDER BY name"
        )
        views = [{"name": row["name"], "type": "view"} for row in cursor.fetchall()]

        return {"tables": tables, "views": views, "path": req.path}
    except sqlite3.DatabaseError as exc:
        raise _sql_error(exc)
    finally:
        conn.close()


@router.post("/table")
def db_table(req: DbTableRequest):
    """Return schema + rows for a single table (paginated)."""
    conn = _connect(req.path)
    try:
        cursor = conn.cursor()

        # Get column info via PRAGMA
        cursor.execute(f'PRAGMA table_info({_name(req.table)})')
        columns = []
        for col in cursor.fetchall():
            columns.append({
                "cid": col["cid"],
                "name": col["name"],
                "type": col["type"],
                "notnull": bool(col["notnull"]),
                "pk": bool(col["pk"]),
            })

        # Fetch rows with pagination
        safe_limit = min(max(1, req.limit), 1000)
        safe_offset = max(0, req.offset)
        cursor.execute(
            f'SELECT * FROM {_name(req.table)} LIMIT ? OFFSET ?',
            (safe_limit, safe_offset),
        )
        rows = [_row(zip(r.keys(), r)) for r in cursor.fetchall()]

        # Total row count
        try:
            total = conn.execute(f'SELECT COUNT(*) FROM {_name(req.table)}').fetchone()[0]
        except sqlite3.OperationalError:
            total = -1

        return {
            "table": req.table,
            "columns": columns,
            "rows": rows,
            "total": total,
            "limit": safe_limit,
            "offset": safe_offset,
        }
    except sqlite3.DatabaseError as exc:
        raise _sql_error(exc)
    finally:
        conn.close()


@router.post("/query")
def db_query(req: DbTableRequest):
    """Run a raw read-only SQL query (SELECT only)."""
    sql = req.table.strip()
    if not sql.upper().startswith(("SELECT", "WITH")):  # the file is opened read-only as well
        raise HTTPException(status_code=400, detail="Only SELECT queries are allowed.")

    conn = _connect(req.path)
    try:
        cursor = conn.cursor()
        cursor.execute(sql)
        col_names = _unique([desc[0] for desc in cursor.description]) if cursor.description else []
        rows = [_row(zip(col_names, row)) for row in cursor.fetchmany(min(max(1, req.limit), 1000))]
        return {"columns": col_names, "rows": rows, "total": len(rows)}
    except sqlite3.DatabaseError as exc:
        raise _sql_error(exc)
    finally:
        conn.close()
