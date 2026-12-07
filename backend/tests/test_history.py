"""Search history: saved snapshots, reuse rules, refresh, patch/delete, import from the cache. Offline mock only."""
import asyncio
import json

from fastapi.testclient import TestClient

from app.main import create_app

from .conftest import make_settings

AU = {"location_code": 2036, "language_code": "en", "limit": 30}


def search(c, **kw):
    r = c.post("/api/search", json={**AU, **kw})
    assert r.status_code == 200, r.text
    return r.json()


def test_search_is_saved_and_reopens_exactly(client):
    res = search(client, keyword="Dentist SEO")
    sid = res["meta"]["search_id"]
    lst = client.get("/api/searches").json()
    assert [s["id"] for s in lst["searches"]] == [sid]
    s = lst["searches"][0]
    assert s["seed"] == "dentist seo" and s["tabs"] == ["broad"] and s["country"]["iso"] == "AU"
    assert s["keyword_count"] == len(res["rows"]) and s["cost_usd"] > 0 and not s["cache_expired"]
    assert lst["history_bytes"] > 0
    tab = client.get(f"/api/searches/{sid}/tabs/broad").json()
    assert tab["rows"] == res["rows"] and tab["meta"]["from_history"] is True


def test_reopens_without_the_cache(client):
    res = search(client, keyword="plumber")
    client.app.state.db._exec("DELETE FROM api_cache")
    tab = client.get(f"/api/searches/{res['meta']['search_id']}/tabs/broad").json()
    assert tab["rows"] == res["rows"]


def test_tab_switch_and_repeat_search_share_one_entry(client):
    sid = search(client, keyword="coffee")["meta"]["search_id"]
    related = search(client, keyword="coffee", mode="related", search_id=sid)
    assert related["meta"]["search_id"] == sid
    again = search(client, keyword="coffee")  # cached: reopens the same entry
    assert again["meta"]["cached"] and again["meta"]["search_id"] == sid
    e = client.get(f"/api/searches/{sid}").json()
    assert sorted(e["tabs"]) == ["broad", "related"]
    assert e["params"]["keyword"] == "coffee" and e["params"]["limit"] == 30
    # different market or options -> its own entry
    other = search(client, keyword="coffee", limit=50)["meta"]["search_id"]
    assert other != sid


def test_refresh_keeps_the_old_entry(client):
    first = search(client, keyword="tea")
    fresh = search(client, keyword="tea", refresh=True, search_id=first["meta"]["search_id"])
    assert fresh["meta"]["search_id"] != first["meta"]["search_id"]
    assert len(client.get("/api/searches").json()["searches"]) == 2
    # the newest entry is the one a repeat cached search reopens
    assert search(client, keyword="tea")["meta"]["search_id"] == fresh["meta"]["search_id"]


def test_expired_cache_makes_a_new_entry_and_is_flagged(client):
    db = client.app.state.db
    sid = search(client, keyword="yoga")["meta"]["search_id"]
    old = "2026-01-01T00:00:00+00:00"
    db._exec("UPDATE api_cache SET fetched_at = ?", (old,))
    db._exec("UPDATE search_tab SET fetched_at = ?", (old,))
    client.app.state.history._refresh_totals(sid)
    assert client.get(f"/api/searches/{sid}").json()["cache_expired"] is True
    new = search(client, keyword="yoga")
    assert not new["meta"]["cached"] and new["meta"]["search_id"] != sid


def test_patch_filter_and_delete(client):
    a = search(client, keyword="dog walker")["meta"]["search_id"]
    b = search(client, keyword="cat sitter", location_code=2840)["meta"]["search_id"]
    p = client.patch(f"/api/searches/{a}", json={"label": "Pet client", "pinned": True,
                                                  "view": {"mode": "broad", "filters": {"volMin": "100"}}}).json()
    assert p["label"] == "Pet client" and p["pinned"] and p["view"]["filters"]["volMin"] == "100"
    ids = lambda **q: [s["id"] for s in client.get("/api/searches", params=q).json()["searches"]]
    assert ids() == [a, b]  # pinned first
    assert ids(q="pet") == [a] and ids(q="cat") == [b]
    assert ids(pinned="true") == [a] and ids(country="US") == [b]
    assert {c["iso"] for c in client.get("/api/searches").json()["countries"]} == {"AU", "US"}
    assert client.delete(f"/api/searches/{a}").status_code == 200
    assert client.get(f"/api/searches/{a}").status_code == 404
    assert client.get(f"/api/searches/{a}/tabs/broad").status_code == 404
    assert ids() == [b]


def test_regional_volume_added_later_is_saved(client):
    res = search(client, keyword="roofer")
    sid = res["meta"]["search_id"]
    rows = [{**r, "regional_volume": 10} for r in res["rows"]]
    region = {"location_code": 9000001, "name": "Victoria,Australia", "type": "State"}
    r = client.put(f"/api/searches/{sid}/tabs/broad", json={"rows": rows, "meta": {"region": region}})
    assert r.status_code == 200
    tab = client.get(f"/api/searches/{sid}/tabs/broad").json()
    assert tab["rows"][0]["regional_volume"] == 10 and tab["meta"]["region"]["name"].startswith("Victoria")
    assert tab["meta"]["cost_usd"] == res["meta"]["cost_usd"]
    assert client.get(f"/api/searches/{sid}").json()["has_regional"] is True


def test_import_rebuilds_past_searches_from_the_cache(tmp_path):
    app = create_app(make_settings(tmp_path))
    with TestClient(app) as c:
        broad = search(c, keyword="dentist seo")
        related = search(c, keyword="dentist seo", mode="related", search_id=broad["meta"]["search_id"])
        c.get("/api/locations/countries")
        db = c.app.state.db
        labs = json.loads(db.meta_get("labs_locations"))
        labs.pop("2124")
        db.meta_set("labs_locations", json.dumps(labs))
        ads = search(c, keyword="maple syrup", location_code=2124, limit=100)
        assert ads["meta"]["source"] == "google_ads"
        # pretend these searches were made before history existed
        db._exec("DELETE FROM search")
        db._exec("DELETE FROM meta WHERE key = 'history_import_done'")
        n = asyncio.run(c.app.state.history.import_from_cache())
        assert n == 3
        got = {s["seed"]: s for s in c.get("/api/searches").json()["searches"]}
        assert set(got) == {"dentist seo", "maple syrup"}
        d = got["dentist seo"]
        assert d["imported"] and sorted(d["tabs"]) == ["broad", "related"] and d["cost_usd"] > 0
        assert c.get(f"/api/searches/{d['id']}/tabs/broad").json()["rows"] == broad["rows"]
        assert c.get(f"/api/searches/{d['id']}/tabs/related").json()["rows"] == related["rows"]
        m = c.get(f"/api/searches/{got['maple syrup']['id']}/tabs/broad").json()
        assert m["rows"] == ads["rows"] and m["rows"][0]["intent"]
        # runs once only
        assert asyncio.run(c.app.state.history.import_from_cache()) == 0
