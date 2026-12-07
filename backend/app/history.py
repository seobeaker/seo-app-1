"""Search history: every keyword search is saved with a frozen copy of its rows, so it reopens for free.

One entry per seed + market + options. Each tab (mode) opened in it is stored separately. Rules:
- a tab switch inside an open entry (search_id given) adds the tab to that entry;
- the same search again while the API cache still holds it reopens the newest matching entry;
- a paid Refresh, or a new search after the cache expired, makes a new entry, so older results are kept.
"""
from __future__ import annotations

import json
import logging
from datetime import datetime, timedelta
from typing import Any

from .config import Settings
from .db import Database, cache_key, utcnow
from .services import LocationService, SearchRequest, SearchService

log = logging.getLogger(__name__)

SIG_FIELDS = ("keyword", "location_code", "language_code", "region_code", "limit", "include_serp_info",
              "include_clickstream_data", "related_depth")


def signature(params: dict) -> str:
    p = {k: params.get(k) for k in SIG_FIELDS}
    p["keyword"] = (p["keyword"] or "").strip().lower()
    return json.dumps(p, sort_keys=True, separators=(",", ":"))


class HistoryService:
    def __init__(self, settings: Settings, db: Database, locations: LocationService):
        self.s, self.db, self.locations = settings, db, locations

    # ---- recording ----------------------------------------------------------
    def record(self, req: SearchRequest, result: dict, imported: bool = False) -> int:
        params = req.model_dump(exclude={"mode", "refresh", "search_id"})
        params["keyword"] = params["keyword"].strip().lower()
        sig = signature(params)
        meta = result["meta"]
        entry = None
        if req.search_id and not req.refresh:
            e = self.db.get_search(req.search_id)
            if e and e["sig"] == sig:
                entry = e
        if entry is None and not req.refresh and meta.get("cached") and not imported:
            entry = self.db.find_search(sig)
        if entry is None:
            sid = self.db.create_search(self._new_fields(sig, params, meta, imported))
        else:
            sid = entry["id"]
        have = {t["mode"] for t in self.db.tabs(sid)}
        if req.mode not in have or not meta.get("cached"):
            self.db.put_tab(sid, req.mode, result["rows"], {**meta, "search_id": sid})
        self._refresh_totals(sid, opened=meta.get("fetched_at") if imported else None)
        return sid

    def _new_fields(self, sig: str, params: dict, meta: dict, imported: bool) -> dict:
        country = self.db.location(params["location_code"]) or {}
        lang = next((l["language_name"] for l in self.locations.labs_map().get(str(params["location_code"]), [])
                     if l["language_code"] == params["language_code"]), None)
        region = meta.get("region") or {}
        f = {
            "sig": sig, "seed": params["keyword"], "location_code": params["location_code"],
            "country_name": country.get("location_name"), "country_iso": country.get("country_iso_code"),
            "language_code": params["language_code"], "language_name": lang,
            "region_code": params.get("region_code"), "region_name": region.get("name"), "region_type": region.get("type"),
            "params_json": json.dumps(params), "source": meta.get("source"), "imported": 1 if imported else 0,
        }
        if imported and meta.get("fetched_at"):
            f["created_at"] = f["opened_at"] = meta["fetched_at"]
        return f

    def _refresh_totals(self, sid: int, opened: str | None = None) -> None:
        tabs = self.db.tabs(sid)
        seen: dict[str, int] = {}
        regional = False
        for rows in self.db.all_tab_rows(sid):
            for r in rows:
                kw = r.get("keyword")
                if kw and kw not in seen:
                    seen[kw] = r.get("search_volume") or 0
                regional = regional or r.get("regional_volume") is not None
        fetched = [t["fetched_at"] for t in tabs if t["fetched_at"]]
        self.db.update_search(
            sid, cost=round(sum(t["cost"] for t in tabs), 4), keyword_count=len(seen), total_volume=sum(seen.values()),
            has_regional=1 if regional else 0, fetched_at=min(fetched) if fetched else None,
            opened_at=opened or utcnow().isoformat(),
        )

    # ---- reading ------------------------------------------------------------
    def _expired(self, fetched_at: str | None) -> bool:
        if not fetched_at:
            return False
        try:
            return utcnow() - datetime.fromisoformat(fetched_at) > timedelta(days=self.s.cache_ttl_days)
        except ValueError:
            return False

    def public(self, e: dict, tabs: list[dict] | None = None) -> dict:
        params = json.loads(e["params_json"])
        return {
            "id": e["id"], "seed": e["seed"], "label": e["label"], "pinned": bool(e["pinned"]),
            "country": {"location_code": e["location_code"], "name": e["country_name"], "iso": e["country_iso"]},
            "language": {"code": e["language_code"], "name": e["language_name"]},
            "region": {"location_code": e["region_code"], "name": e["region_name"], "type": e["region_type"]}
            if e["region_code"] else None,
            "params": params, "source": e["source"], "view": json.loads(e["view_json"] or "{}"),
            "tabs": tabs if tabs is not None else [t for t in (e.get("tabs") or "").split(",") if t],
            "cost_usd": e["cost"], "keyword_count": e["keyword_count"], "total_volume": e["total_volume"],
            "has_regional": bool(e["has_regional"]), "imported": bool(e["imported"]),
            "created_at": e["created_at"], "fetched_at": e["fetched_at"], "opened_at": e["opened_at"],
            "cache_expired": self._expired(e["fetched_at"]),
        }

    def list(self, **filters: Any) -> dict:
        rows = self.db.list_searches(**filters)
        return {
            "searches": [self.public(r) for r in rows],
            "countries": self.db.search_countries(),
            "history_bytes": self.db.history_bytes(),
            "db_bytes": self.db.db_bytes(),
            "cache_ttl_days": self.s.cache_ttl_days,
        }

    def get(self, sid: int) -> dict | None:
        e = self.db.get_search(sid)
        if not e:
            return None
        tabs = [{"mode": t["mode"], "row_count": t["row_count"], "cost_usd": t["cost"], "cached": bool(t["cached"]),
                 "fetched_at": t["fetched_at"]} for t in self.db.tabs(sid)]
        out = self.public(e, [t["mode"] for t in tabs])
        out["tab_details"] = tabs
        return out

    def open_tab(self, sid: int, mode: str) -> dict | None:
        snap = self.db.get_tab(sid, mode)
        if snap is None:
            return None
        self.db.update_search(sid, opened_at=utcnow().isoformat())
        meta = {**snap["meta"], "search_id": sid, "from_history": True}
        return {"rows": snap["rows"], "meta": meta}

    def replace_rows(self, sid: int, mode: str, rows: list[dict], meta: dict) -> bool:
        snap = self.db.get_tab(sid, mode)
        if snap is None:
            return False
        keep = {k: snap["meta"].get(k) for k in ("cost_usd", "cached", "fetched_at", "source", "seed", "mode")}
        self.db.put_tab(sid, mode, rows, {**snap["meta"], **meta, **keep})
        e = self.db.get_search(sid)
        region = meta.get("region")
        if region and e and not e["region_code"]:
            self.db.update_search(sid, region_name=region.get("name"), region_type=region.get("type"))
        self._refresh_totals(sid, opened=e["opened_at"] if e else None)
        return True

    # ---- one-time import of searches made before history existed --------------
    async def import_from_cache(self) -> int:
        if self.db.meta_get("history_import_done"):
            return 0
        n = 0
        for row in self.db.cache_rows(tuple(IMPORT_ENDPOINTS)):
            try:
                if await self._import_one(row):
                    n += 1
            except Exception as exc:  # noqa: BLE001 - an odd old row must never stop the app starting
                log.warning("history import skipped a cache row (%s): %s", row["endpoint"], exc)
        self.db.meta_set("history_import_done", utcnow().isoformat())
        if n:
            log.info("history: imported %d past searches from the API cache", n)
        return n

    async def _import_one(self, row: dict) -> bool:
        body = json.loads(row["request_json"])
        if not isinstance(body, list) or not body:
            return False
        task = body[0]
        ep = row["endpoint"]
        labs = ep != KFK
        common = {"location_code": task["location_code"], "language_code": task.get("language_code") or "en"}
        candidates: list[dict] = []
        if ep.endswith("keyword_suggestions/live"):
            mode = "phrase" if task.get("exact_match") else "questions" if task.get("filters") else "broad"
            candidates.append({"keyword": task["keyword"], "mode": mode, "limit": task.get("limit", 100)})
        elif ep.endswith("related_keywords/live"):
            candidates.append({"keyword": task["keyword"], "mode": "related", "limit": task.get("limit", 100),
                               "related_depth": task.get("depth", 3)})
        elif ep.endswith("keyword_ideas/live"):
            candidates.append({"keyword": task["keywords"][0], "mode": "ideas", "limit": task.get("limit", 100)})
        else:  # Google Ads: mode and limit are not in the request, so find the pair whose intent call is cached
            for mode in ("broad", "phrase"):
                for limit in (100, 50, 200, 500, 1000):
                    candidates.append({"keyword": task["keywords"][0], "mode": mode, "limit": limit})
        best = None
        for c in candidates:
            opts = {"include_serp_info": task.get("include_serp_info", True),
                    "include_clickstream_data": task.get("include_clickstream_data", False)} if labs else {}
            req = SearchRequest(**common, **opts, **c)
            fake = _CacheOnly(self.db)
            svc = SearchService(self.s, self.db, fake, _ImportLocations(self.locations, labs))  # type: ignore[arg-type]
            try:
                res = await svc.search(req)
            except _Miss:
                continue
            if not res["rows"]:
                continue
            res["meta"].update(cost_usd=round(fake.cost, 4), cached=True, fetched_at=row["fetched_at"], imported=True)
            if not fake.missing_intent:
                best = (req, res)
                break
            best = best or (req, res)
        if not best:
            return False
        req, res = best
        sig = signature({**req.model_dump(), "keyword": req.keyword.strip().lower()})
        existing = self.db.find_search(sig)
        if existing and existing["imported"]:
            req = req.model_copy(update={"search_id": existing["id"]})
        if existing and req.mode in {t["mode"] for t in self.db.tabs(existing["id"])}:
            return False
        self.record(req, res, imported=True)
        return True


KFK = "keywords_data/google_ads/keywords_for_keywords/live"
IMPORT_ENDPOINTS = (
    "dataforseo_labs/google/keyword_suggestions/live",
    "dataforseo_labs/google/related_keywords/live",
    "dataforseo_labs/google/keyword_ideas/live",
    KFK,
)


class _Miss(Exception):
    pass


class _CacheOnly:
    """Stands in for DataForSEOClient during the import: answers only from the cache, never calls the API."""

    def __init__(self, db: Database):
        self.db = db
        self.cost = 0.0
        self.missing_intent = False

    async def call(self, endpoint: str, task: dict | None = None, **_: Any) -> dict:
        hit = self.db.cache_any(cache_key(endpoint, [task] if task is not None else None))
        if not hit:
            if endpoint.endswith("search_intent/live"):
                self.missing_intent = True
                return {"result": [], "cost": 0.0, "cached": True, "fetched_at": None}
            raise _Miss(endpoint)
        self.cost += hit["cost"]
        return {**hit["response"], "cost": 0.0, "cached": True, "fetched_at": hit["fetched_at"]}


class _ImportLocations:
    def __init__(self, real: LocationService, labs: bool):
        self.real, self.labs = real, labs

    async def ensure(self, force: bool = False) -> None:
        return None

    def is_labs(self, location_code: int) -> bool:
        return self.labs
