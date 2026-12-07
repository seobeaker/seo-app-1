"""SQLite storage: API response cache, spend log, locations, saved keyword lists, search history."""
from __future__ import annotations

import hashlib
import json
import sqlite3
import threading
import zlib
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

SCHEMA = """
CREATE TABLE IF NOT EXISTS api_cache (
    key TEXT PRIMARY KEY,
    endpoint TEXT NOT NULL,
    request_json TEXT NOT NULL,
    response_json TEXT NOT NULL,
    cost REAL NOT NULL DEFAULT 0,
    fetched_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS api_calls (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts TEXT NOT NULL,
    day TEXT NOT NULL,
    endpoint TEXT NOT NULL,
    cost REAL NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_api_calls_day ON api_calls(day);
CREATE TABLE IF NOT EXISTS locations (
    location_code INTEGER PRIMARY KEY,
    location_name TEXT NOT NULL,
    location_code_parent INTEGER,
    country_iso_code TEXT,
    location_type TEXT
);
CREATE INDEX IF NOT EXISTS idx_locations_parent ON locations(location_code_parent);
CREATE INDEX IF NOT EXISTS idx_locations_country ON locations(country_iso_code, location_type);
CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS lists (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS list_items (
    list_id INTEGER NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
    keyword TEXT NOT NULL,
    data_json TEXT NOT NULL,
    added_at TEXT NOT NULL,
    PRIMARY KEY (list_id, keyword)
);
-- Search history: one row per seed + market + options; each tab (mode) opened in it keeps a frozen copy of
-- the rows exactly as shown, so a past search reopens without the API cache (which expires after 30 days).
CREATE TABLE IF NOT EXISTS search (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sig TEXT NOT NULL,                 -- seed + market + options, mode excluded; finds the entry to reuse
    seed TEXT NOT NULL,
    location_code INTEGER NOT NULL,
    country_name TEXT,
    country_iso TEXT,
    language_code TEXT NOT NULL,
    language_name TEXT,
    region_code INTEGER,
    region_name TEXT,
    region_type TEXT,
    params_json TEXT NOT NULL,         -- SearchRequest fields (minus mode/refresh) to refresh with the same inputs
    source TEXT,                       -- labs | google_ads
    label TEXT NOT NULL DEFAULT '',
    pinned INTEGER NOT NULL DEFAULT 0,
    view_json TEXT NOT NULL DEFAULT '{}',  -- last tab, filters, keyword group
    cost REAL NOT NULL DEFAULT 0,
    keyword_count INTEGER NOT NULL DEFAULT 0,
    total_volume INTEGER NOT NULL DEFAULT 0,
    has_regional INTEGER NOT NULL DEFAULT 0,
    imported INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    fetched_at TEXT,
    opened_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_search_sig ON search(sig);
CREATE INDEX IF NOT EXISTS idx_search_opened ON search(opened_at);
CREATE TABLE IF NOT EXISTS search_tab (
    search_id INTEGER NOT NULL REFERENCES search(id) ON DELETE CASCADE,
    mode TEXT NOT NULL,
    row_count INTEGER NOT NULL,
    cost REAL NOT NULL DEFAULT 0,
    cached INTEGER NOT NULL DEFAULT 0,
    fetched_at TEXT,
    saved_at TEXT NOT NULL,
    schema_version INTEGER NOT NULL DEFAULT 1,
    data BLOB NOT NULL,                -- zlib(JSON {"rows": [...], "meta": {...}})
    PRIMARY KEY (search_id, mode)
);
"""


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


def cache_key(endpoint: str, body: Any) -> str:
    raw = endpoint + "|" + json.dumps(body, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(raw.encode()).hexdigest()


class Database:
    def __init__(self, path: str):
        if path != ":memory:":
            Path(path).parent.mkdir(parents=True, exist_ok=True)
        self._conn = sqlite3.connect(path, check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        self._conn.execute("PRAGMA foreign_keys = ON")
        self._conn.execute("PRAGMA journal_mode = WAL") if path != ":memory:" else None
        self._lock = threading.Lock()
        with self._lock:
            self._conn.executescript(SCHEMA)
            self._conn.commit()

    def _exec(self, sql: str, params: tuple = ()) -> sqlite3.Cursor:
        with self._lock:
            cur = self._conn.execute(sql, params)
            self._conn.commit()
            return cur

    def _all(self, sql: str, params: tuple = ()) -> list[sqlite3.Row]:
        with self._lock:
            return self._conn.execute(sql, params).fetchall()

    # ---- cache -------------------------------------------------------------
    def cache_get(self, key: str, ttl_days: int) -> dict | None:
        rows = self._all("SELECT response_json, fetched_at FROM api_cache WHERE key = ?", (key,))
        if not rows:
            return None
        fetched_at = datetime.fromisoformat(rows[0]["fetched_at"])
        if utcnow() - fetched_at > timedelta(days=ttl_days):
            return None
        return {"response": json.loads(rows[0]["response_json"]), "fetched_at": rows[0]["fetched_at"]}

    def cache_put(self, key: str, endpoint: str, body: Any, response: dict, cost: float) -> str:
        fetched_at = utcnow().isoformat()
        self._exec(
            "INSERT OR REPLACE INTO api_cache(key, endpoint, request_json, response_json, cost, fetched_at)"
            " VALUES (?,?,?,?,?,?)",
            (key, endpoint, json.dumps(body), json.dumps(response), cost, fetched_at),
        )
        return fetched_at

    # ---- spend -------------------------------------------------------------
    def log_call(self, endpoint: str, cost: float) -> None:
        now = utcnow()
        self._exec(
            "INSERT INTO api_calls(ts, day, endpoint, cost) VALUES (?,?,?,?)",
            (now.isoformat(), now.date().isoformat(), endpoint, cost),
        )

    def spend_today(self) -> float:
        rows = self._all(
            "SELECT COALESCE(SUM(cost), 0) AS s FROM api_calls WHERE day = ?", (utcnow().date().isoformat(),)
        )
        return float(rows[0]["s"])

    def spend_total(self) -> float:
        return float(self._all("SELECT COALESCE(SUM(cost), 0) AS s FROM api_calls")[0]["s"])

    # ---- meta --------------------------------------------------------------
    def meta_get(self, key: str) -> str | None:
        rows = self._all("SELECT value FROM meta WHERE key = ?", (key,))
        return rows[0]["value"] if rows else None

    def meta_set(self, key: str, value: str) -> None:
        self._exec("INSERT OR REPLACE INTO meta(key, value) VALUES (?, ?)", (key, value))

    # ---- locations ---------------------------------------------------------
    def replace_locations(self, items: list[dict]) -> None:
        with self._lock:
            self._conn.execute("DELETE FROM locations")
            self._conn.executemany(
                "INSERT OR REPLACE INTO locations VALUES (?,?,?,?,?)",
                [
                    (
                        i["location_code"],
                        i["location_name"],
                        i.get("location_code_parent"),
                        i.get("country_iso_code"),
                        i.get("location_type"),
                    )
                    for i in items
                ],
            )
            self._conn.commit()

    def locations_count(self) -> int:
        return int(self._all("SELECT COUNT(*) AS c FROM locations")[0]["c"])

    def countries(self) -> list[dict]:
        rows = self._all(
            "SELECT * FROM locations WHERE location_type = 'Country' ORDER BY location_name"
        )
        return [dict(r) for r in rows]

    def location(self, code: int) -> dict | None:
        rows = self._all("SELECT * FROM locations WHERE location_code = ?", (code,))
        return dict(rows[0]) if rows else None

    def children(self, parent_code: int, cities: bool | None = None) -> list[dict]:
        sql = "SELECT * FROM locations WHERE location_code_parent = ?"
        if cities is True:
            sql += " AND location_type = 'City'"
        elif cities is False:
            sql += " AND location_type != 'City'"
        rows = self._all(sql + " ORDER BY location_name", (parent_code,))
        return [dict(r) for r in rows]

    # ---- lists -------------------------------------------------------------
    def lists(self) -> list[dict]:
        rows = self._all(
            "SELECT l.id, l.name, l.created_at, COUNT(i.keyword) AS count FROM lists l"
            " LEFT JOIN list_items i ON i.list_id = l.id GROUP BY l.id ORDER BY l.created_at DESC"
        )
        return [dict(r) for r in rows]

    def create_list(self, name: str) -> dict:
        cur = self._exec("INSERT INTO lists(name, created_at) VALUES (?, ?)", (name, utcnow().isoformat()))
        return {"id": cur.lastrowid, "name": name, "count": 0}

    def delete_list(self, list_id: int) -> None:
        self._exec("DELETE FROM lists WHERE id = ?", (list_id,))

    def get_list(self, list_id: int) -> dict | None:
        rows = self._all("SELECT * FROM lists WHERE id = ?", (list_id,))
        if not rows:
            return None
        items = self._all(
            "SELECT keyword, data_json, added_at FROM list_items WHERE list_id = ? ORDER BY added_at", (list_id,)
        )
        return {
            **dict(rows[0]),
            "items": [{**json.loads(r["data_json"]), "keyword": r["keyword"], "added_at": r["added_at"]} for r in items],
        }

    def add_list_items(self, list_id: int, items: list[dict]) -> int:
        now = utcnow().isoformat()
        with self._lock:
            self._conn.executemany(
                "INSERT OR REPLACE INTO list_items(list_id, keyword, data_json, added_at) VALUES (?,?,?,?)",
                [(list_id, i["keyword"], json.dumps(i), now) for i in items],
            )
            self._conn.commit()
        return len(items)

    def remove_list_items(self, list_id: int, keywords: list[str]) -> None:
        with self._lock:
            self._conn.executemany(
                "DELETE FROM list_items WHERE list_id = ? AND keyword = ?", [(list_id, k) for k in keywords]
            )
            self._conn.commit()

    def search_cities(self, country_iso: str, q: str, limit: int = 50) -> list[dict]:
        rows = self._all(
            "SELECT * FROM locations WHERE country_iso_code = ? AND location_type IN ('City','Municipality')"
            " AND location_name LIKE ? ORDER BY length(location_name), location_name LIMIT ?",
            (country_iso, f"{q}%", limit),
        )
        return [dict(r) for r in rows]

    # ---- search history ----------------------------------------------------
    def find_search(self, sig: str) -> dict | None:
        rows = self._all("SELECT * FROM search WHERE sig = ? ORDER BY id DESC LIMIT 1", (sig,))
        return dict(rows[0]) if rows else None

    def get_search(self, search_id: int) -> dict | None:
        rows = self._all("SELECT * FROM search WHERE id = ?", (search_id,))
        return dict(rows[0]) if rows else None

    def create_search(self, fields: dict) -> int:
        now = utcnow().isoformat()
        fields = {"created_at": now, "opened_at": now, **fields}
        cols = ",".join(fields)
        cur = self._exec(f"INSERT INTO search({cols}) VALUES ({','.join('?' * len(fields))})", tuple(fields.values()))
        return int(cur.lastrowid)

    def update_search(self, search_id: int, **fields: Any) -> bool:
        if not fields:
            return True
        sets = ",".join(f"{k} = ?" for k in fields)
        return self._exec(f"UPDATE search SET {sets} WHERE id = ?", (*fields.values(), search_id)).rowcount > 0

    def delete_search(self, search_id: int) -> bool:
        return self._exec("DELETE FROM search WHERE id = ?", (search_id,)).rowcount > 0

    def list_searches(self, q: str = "", country: str = "", date_from: str = "", date_to: str = "",
                      pinned: bool = False, limit: int = 500) -> list[dict]:
        sql = "SELECT s.*, (SELECT group_concat(mode) FROM search_tab t WHERE t.search_id = s.id) AS tabs FROM search s WHERE 1=1"
        params: list[Any] = []
        if q.strip():
            sql += " AND (s.seed LIKE ? OR s.label LIKE ?)"
            params += [f"%{q.strip().lower()}%", f"%{q.strip()}%"]
        if country:
            sql += " AND s.country_iso = ?"
            params.append(country.upper())
        if date_from:
            sql += " AND substr(COALESCE(s.fetched_at, s.created_at), 1, 10) >= ?"
            params.append(date_from)
        if date_to:
            sql += " AND substr(COALESCE(s.fetched_at, s.created_at), 1, 10) <= ?"
            params.append(date_to)
        if pinned:
            sql += " AND s.pinned = 1"
        sql += " ORDER BY s.pinned DESC, s.opened_at DESC, s.id DESC LIMIT ?"
        params.append(limit)
        return [dict(r) for r in self._all(sql, tuple(params))]

    def search_countries(self) -> list[dict]:
        rows = self._all("SELECT DISTINCT country_iso AS iso, country_name AS name FROM search"
                         " WHERE country_iso IS NOT NULL ORDER BY country_name")
        return [dict(r) for r in rows]

    def put_tab(self, search_id: int, mode: str, rows: list[dict], meta: dict) -> None:
        blob = zlib.compress(json.dumps({"rows": rows, "meta": meta}, separators=(",", ":")).encode(), 6)
        self._exec(
            "INSERT OR REPLACE INTO search_tab(search_id, mode, row_count, cost, cached, fetched_at, saved_at, data)"
            " VALUES (?,?,?,?,?,?,?,?)",
            (search_id, mode, len(rows), float(meta.get("cost_usd") or 0), 1 if meta.get("cached") else 0,
             meta.get("fetched_at"), utcnow().isoformat(), blob),
        )

    def tabs(self, search_id: int) -> list[dict]:
        rows = self._all("SELECT search_id, mode, row_count, cost, cached, fetched_at, saved_at FROM search_tab"
                         " WHERE search_id = ? ORDER BY saved_at", (search_id,))
        return [dict(r) for r in rows]

    def get_tab(self, search_id: int, mode: str) -> dict | None:
        rows = self._all("SELECT data FROM search_tab WHERE search_id = ? AND mode = ?", (search_id, mode))
        return json.loads(zlib.decompress(rows[0]["data"])) if rows else None

    def all_tab_rows(self, search_id: int) -> list[list[dict]]:
        rows = self._all("SELECT data FROM search_tab WHERE search_id = ?", (search_id,))
        return [json.loads(zlib.decompress(r["data"]))["rows"] for r in rows]

    def history_bytes(self) -> int:
        return int(self._all("SELECT COALESCE(SUM(length(data)), 0) AS b FROM search_tab")[0]["b"])

    def db_bytes(self) -> int:
        r = self._all("SELECT page_count * page_size AS b FROM pragma_page_count(), pragma_page_size()")
        return int(r[0]["b"])

    def cache_rows(self, endpoints: tuple[str, ...]) -> list[dict]:
        q = ",".join("?" * len(endpoints))
        rows = self._all(f"SELECT key, endpoint, request_json, cost, fetched_at FROM api_cache WHERE endpoint IN ({q})"
                         " ORDER BY fetched_at", endpoints)
        return [dict(r) for r in rows]

    def cache_any(self, key: str) -> dict | None:
        """A cache row regardless of age (the history import rebuilds old searches from these)."""
        rows = self._all("SELECT response_json, cost, fetched_at FROM api_cache WHERE key = ?", (key,))
        if not rows:
            return None
        return {"response": json.loads(rows[0]["response_json"]), "cost": float(rows[0]["cost"]),
                "fetched_at": rows[0]["fetched_at"]}
