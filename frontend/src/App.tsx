import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { RowSelectionState } from "@tanstack/react-table";
import { api } from "./api";
import type { Country, Estimate, Filters, HistoryEntry, KeywordRow, Language, Loc, Mode, SearchParams, SearchResponse } from "./types";
import { LocationPicker, flag } from "./components/LocationPicker";
import { FiltersBar } from "./components/FiltersBar";
import { GroupSidebar } from "./components/GroupSidebar";
import { KeywordTable } from "./components/KeywordTable";
import { ListsPanel } from "./components/ListsPanel";
import { SaveToList } from "./components/SaveToList";
import { Popover } from "./components/Popover";
import { HistoryPage, MODE_LABEL } from "./components/HistoryPage";
import { applyFilters, emptyFilters } from "./lib/filters";
import { copyText, downloadCsv, safeFilename, toCsv, toTsv } from "./lib/export";
import { fmtInt, fmtUsd, relativeAge } from "./lib/format";
import { Flask, History, List, Refresh, Search, Sun } from "./components/Icons";

const MODES: { key: Mode; label: string; hint: string }[] = [
  { key: "broad", label: "Broad match", hint: "Keywords that contain your seed words (Labs keyword suggestions)" },
  { key: "phrase", label: "Phrase match", hint: "Keywords containing the seed phrase in order (exact_match)" },
  { key: "related", label: "Related", hint: "Google 'searches related to' graph" },
  { key: "ideas", label: "Ideas", hint: "Keywords from the same product/service categories" },
];

const btn = "ghost sm";

type Route = { view: "search"; id: number | null } | { view: "history" };

function parseHash(): Route {
  const h = window.location.hash.slice(1);
  if (h === "history") return { view: "history" };
  const m = h.match(/^search\/(\d+)$/);
  return { view: "search", id: m ? Number(m[1]) : null };
}

const fmtDay = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "–";

function initialTheme(): "light" | "dark" {
  try {
    const t = localStorage.getItem("sl-theme");
    if (t === "light" || t === "dark") return t;
  } catch { /* storage blocked */ }
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

export default function App() {
  const [health, setHealth] = useState<{ mock: boolean; credentials_set: boolean; cache_ttl_days: number } | null>(null);
  const [route, setRoute] = useState<Route>(parseHash);
  const [entry, setEntry] = useState<HistoryEntry | null>(null);  // the history entry of the results on screen
  const shownId = useRef<number | null>(null);                    // its id, readable inside effects
  const restore = useRef<{ region: Loc | null; city: Loc | null } | null>(null);
  const [countries, setCountries] = useState<Country[]>([]);
  const [country, setCountry] = useState<Country | null>(null);
  const [region, setRegion] = useState<Loc | null>(null);
  const [city, setCity] = useState<Loc | null>(null);
  const [languages, setLanguages] = useState<Language[]>([]);
  const [language, setLanguage] = useState("en");

  const [keyword, setKeyword] = useState("");
  const [mode, setMode] = useState<Mode>("broad");
  const [questions, setQuestions] = useState(false);
  const [limit, setLimit] = useState(100);
  const [depth, setDepth] = useState(3);
  const [serpInfo, setSerpInfo] = useState(true);
  const [clickstream, setClickstream] = useState(false);

  const [estimate, setEstimate] = useState<Estimate | null>(null);
  const [result, setResult] = useState<SearchResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filters, setFilters] = useState<Filters>(emptyFilters);
  const [selection, setSelection] = useState<RowSelectionState>({});
  const [listsOpen, setListsOpen] = useState(false);
  const [listsVersion, setListsVersion] = useState(0);
  const [toast, setToast] = useState<string | null>(null);
  const [usage, setUsage] = useState<{ spent_today_usd: number; cap_usd: number } | null>(null);
  const toastTimer = useRef<number | undefined>(undefined);
  const [theme, setTheme] = useState(initialTheme);

  // Same light / dark switch as seo-app-3 and seo-app-4 (shared localStorage key).
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try { localStorage.setItem("sl-theme", theme); } catch { /* ignore */ }
  }, [theme]);

  const notify = useCallback((m: string) => {
    setToast(m);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 3000);
  }, []);

  // ---- bootstrap ----------------------------------------------------------
  useEffect(() => {
    api.health().then((h) => {
      setHealth(h);
      setLanguage(h.default_language_code);
      return api.countries().then((cs) => {
        setCountries(cs);
        setCountry(cs.find((c) => c.iso === h.default_country_iso) ?? cs[0] ?? null);
      });
    }).catch((e) => setError(`Cannot reach the backend: ${e.message}`));
    api.usage().then(setUsage).catch(() => {});
  }, []);

  useEffect(() => {
    if (!country) return;
    const r = restore.current;
    restore.current = null;
    setRegion(r?.region ?? null);
    setCity(r?.city ?? null);
    api.languages(country.location_code).then((ls) => {
      setLanguages(ls);
      setLanguage((cur) => (ls.some((l) => l.language_code === cur) ? cur : ls.find((l) => l.language_code === "en")?.language_code ?? ls[0]?.language_code ?? "en"));
    }).catch(() => setLanguages([{ language_code: "en", language_name: "English" }]));
  }, [country]);

  // ---- routing (#search, #search/<id>, #history) ---------------------------
  useEffect(() => {
    const on = () => { setRoute(parseHash()); window.scrollTo(0, 0); };
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);

  const showEntry = useCallback((id: number) => {
    shownId.current = id;
    if (window.location.hash !== `#search/${id}`) window.location.hash = `search/${id}`;
    api.searchEntry(id).then(setEntry).catch(() => setEntry(null));
  }, []);

  const regionLoc = city ?? region;
  const effectiveMode: Mode = questions ? "questions" : mode;

  const params: SearchParams | null = useMemo(() => country && keyword.trim() ? {
    keyword: keyword.trim(), location_code: country.location_code, language_code: language, mode: effectiveMode,
    region_code: regionLoc?.location_code ?? null, limit, include_serp_info: serpInfo,
    include_clickstream_data: clickstream, related_depth: depth,
  } : null, [country, keyword, language, effectiveMode, regionLoc, limit, serpInfo, clickstream, depth]);

  // ---- live cost estimate -------------------------------------------------
  useEffect(() => {
    if (!params) { setEstimate(null); return; }
    const t = setTimeout(() => api.estimate(params).then(setEstimate).catch(() => setEstimate(null)), 300);
    return () => clearTimeout(t);
  }, [params]);

  const runSearch = useCallback(async (p: SearchParams | null, refresh = false) => {
    if (!p) return;
    setLoading(true);
    setError(null);
    try {
      const r = await api.search({ ...p, refresh });
      setResult(r);
      setSelection({});
      setFilters((f) => ({ ...emptyFilters, exactPhrase: false, intents: f.intents }));
      if (r.meta.search_id) showEntry(r.meta.search_id);
      if (r.meta.cached) notify("Loaded from cache: no cost");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
      api.usage().then(setUsage).catch(() => {});
    }
  }, [notify, showEntry]);

  // ---- open a past search: restore the form, the tab and the filters; no API call ----
  const openPast = useCallback(async (id: number) => {
    setLoading(true);
    setError(null);
    try {
      const e = await api.searchEntry(id);
      const tabMode: Mode = e.view.mode && e.tabs.includes(e.view.mode) ? e.view.mode : e.tabs[e.tabs.length - 1];
      const tab = await api.searchTab(id, tabMode);
      const c = countries.find((x) => x.location_code === e.country.location_code) ?? null;
      const loc: Loc | null = e.region?.name ? {
        location_code: e.region.location_code, name: e.region.name.split(",")[0], full_name: e.region.name,
        type: e.region.type ?? "", parent: null,
      } : null;
      const isCity = loc?.type === "City";
      if (c && c !== country) {
        restore.current = { region: isCity ? null : loc, city: isCity ? loc : null };
        setCountry(c);
      } else {
        setRegion(isCity ? null : loc);
        setCity(isCity ? loc : null);
      }
      setLanguage(e.params.language_code);
      setKeyword(e.seed);
      setLimit(e.params.limit);
      setDepth(e.params.related_depth);
      setSerpInfo(e.params.include_serp_info);
      setClickstream(e.params.include_clickstream_data);
      setQuestions(tabMode === "questions");
      setMode(tabMode === "questions" ? (e.view.baseMode ?? "broad") : tabMode);
      setFilters(e.view.filters ? { ...emptyFilters, ...e.view.filters } : emptyFilters);
      setSelection({});
      setResult(tab);
      setEntry(e);
      shownId.current = id;
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [countries, country]);

  useEffect(() => {
    if (route.view !== "search" || route.id == null || !countries.length) return;
    if (route.id !== shownId.current) void openPast(route.id);
  }, [route, countries]); // eslint-disable-line react-hooks/exhaustive-deps

  // Remember the tab and filters of the search on screen, so it reopens as you left it.
  useEffect(() => {
    if (!entry || !result || result.meta.search_id !== entry.id) return;
    const t = window.setTimeout(() => {
      api.patchSearch(entry.id, { view: { mode: questions ? "questions" : mode, baseMode: mode, filters } }).catch(() => {});
    }, 600);
    return () => window.clearTimeout(t);
  }, [filters, mode, questions, entry, result]);

  // Switching tabs / questions re-runs the current search (usually a cache hit when revisited).
  const lastSeed = result?.meta.seed;
  const switchMode = async (m: Mode, q: boolean) => {
    const next: Mode = q ? "questions" : m;
    if (entry && entry.tabs.includes(next)) {  // saved in this search: show the saved copy, free
      setMode(m);
      setQuestions(q);
      setLoading(true);
      try {
        setResult(await api.searchTab(entry.id, next));
        setSelection({});
        setFilters((f) => ({ ...emptyFilters, exactPhrase: false, intents: f.intents }));
      } catch (e) { setError((e as Error).message); } finally { setLoading(false); }
      return;
    }
    if (entry?.cache_expired && params && !window.confirm(
      `“${MODE_LABEL[next]}” was not opened in this search and its cache may have expired. Fetching it may cost up to ${fmtUsd((await api.estimate({ ...params, mode: next })).total_usd)}. Continue?`)) return;
    setMode(m);
    setQuestions(q);
    if (lastSeed && params) runSearch({ ...params, keyword: lastSeed, mode: next, search_id: entry?.id ?? null });
  };

  // ---- derived ------------------------------------------------------------
  const rows = result?.rows ?? [];
  const filtered = useMemo(() => applyFilters(rows, filters, result?.meta.seed ?? ""), [rows, filters, result]);
  const selectedRows = useMemo(() => filtered.filter((r) => selection[r.keyword]), [filtered, selection]);
  const exportRows = selectedRows.length ? selectedRows : filtered;
  const regionLabel = result?.meta.region ? result.meta.region.name.split(",")[0] : null;
  const totalVol = filtered.reduce((s, r) => s + (r.search_volume ?? 0), 0);
  const kds = filtered.map((r) => r.kd).filter((k): k is number => k != null);
  const avgKd = kds.length ? Math.round(kds.reduce((a, b) => a + b, 0) / kds.length) : null;
  const canAddRegional = !!(result && regionLoc && result.meta.region?.location_code !== regionLoc.location_code);

  const addRegional = async () => {
    if (!result || !regionLoc) return;
    setLoading(true);
    try {
      const kws = filtered.slice(0, 1000).map((r) => r.keyword);
      const r = await api.regionalVolume(kws, regionLoc.location_code, language);
      const vols = new Map(r.rows.map((x) => [x.keyword, x.search_volume]));
      const next: SearchResponse = {
        rows: result.rows.map((row) => ({ ...row, regional_volume: vols.get(row.keyword) ?? null })),
        meta: { ...result.meta, region: { location_code: regionLoc.location_code, name: regionLoc.full_name, type: regionLoc.type }, regional_fetched_at: r.fetched_at },
      };
      setResult(next);
      const sid = result.meta.search_id;
      if (sid) api.saveTabRows(sid, result.meta.mode, next.rows, { region: next.meta.region, regional_fetched_at: r.fetched_at })
        .then(() => api.searchEntry(sid).then(setEntry)).catch(() => notify("Could not save regional volume to history"));
      notify(r.cached ? "Regional volume from cache" : `Regional volume added (${fmtUsd(r.cost)})`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
      api.usage().then(setUsage).catch(() => {});
    }
  };

  const refreshPast = async (e: HistoryEntry) => {
    const m: Mode = e.view.mode ?? e.tabs[0] ?? "broad";
    const p: SearchParams = { ...e.params, mode: m };
    try {
      const est = await api.estimate(p);
      if (!window.confirm(`Refresh “${e.seed}” (${MODE_LABEL[m]}) from DataForSEO? Estimated ${fmtUsd(est.total_usd)}. The saved results stay in history.`)) return;
      setLoading(true);
      const r = await api.search({ ...p, refresh: true });
      if (r.meta.search_id) { shownId.current = null; window.location.hash = `search/${r.meta.search_id}`; }
      notify(`Refreshed (${fmtUsd(r.meta.cost_usd)})`);
    } catch (err) {
      notify((err as Error).message);
    } finally {
      setLoading(false);
      api.usage().then(setUsage).catch(() => {});
    }
  };

  const exportName = () => safeFilename(`${result?.meta.seed ?? "keywords"}-${country?.iso ?? ""}${regionLabel ? "-" + regionLabel : ""}-${effectiveMode}`);
  const exportOpts = { regionLabel };

  return (
    <div className="app">
      <nav className="rail" aria-label="Main">
        <div className="logo" title="Search Lab"><Flask /></div>
        <a href={entry ? `#search/${entry.id}` : "#search"} className={!listsOpen && route.view === "search" ? "on" : ""} data-tip="Keyword search"
          aria-label="Keyword search" onClick={() => setListsOpen(false)}><Search /></a>
        <a href="#history" className={!listsOpen && route.view === "history" ? "on" : ""} data-tip="Past searches" aria-label="Past searches"
          onClick={() => setListsOpen(false)}><History /></a>
        <button className={listsOpen ? "on" : ""} data-tip="Saved lists" aria-label="Saved lists" onClick={() => setListsOpen(true)}><List /></button>
        <div className="spacer" />
        <button onClick={() => setTheme(theme === "dark" ? "light" : "dark")} aria-label="Switch light or dark theme" title="Light / dark"><Sun /></button>
        <div className="avatar">D</div>
      </nav>

      <div className="main">
        <header className="top">
          <div className="brand">SEARCH LAB<span className="hide-sm">Keyword Research</span></div>
          <div className="top-r">
            {health?.mock && <span className="chip mock" title="DATAFORSEO_MOCK=true: sample data, no API calls">Sample data mode</span>}
            {health && !health.mock && !health.credentials_set && <span className="chip bad">DataForSEO credentials missing in .env</span>}
            {usage && <span className="chip hide-sm" title="Actual DataForSEO spend logged today (UTC)">Today <b>{fmtUsd(usage.spent_today_usd)}</b> / {fmtUsd(usage.cap_usd)} cap</span>}
            <button className="ghost" onClick={() => setListsOpen(true)}><List sm /> Saved lists</button>
          </div>
        </header>

        <div className="page">
          {route.view === "history" && <HistoryPage notify={notify} onRefresh={(e) => void refreshPast(e)} />}
          {route.view === "search" && <>
          {/* Search */}
          <section className="card px-7 py-6">
            <p className="eyebrow">Keyword research</p>
            <h1 className="text-[26px] font-semibold tracking-tight">
              Keyword ideas{result && <span className="font-medium text-fg-3"> for “{result.meta.seed}”</span>}
              {entry?.label && result?.meta.search_id === entry.id && <span className="tag t-blue ml-3 align-middle !text-[12px]">{entry.label}</span>}
            </h1>
            <form className="mt-5 flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); runSearch(params); }}>
              <div className="flex min-w-64 flex-1 flex-col gap-1.5">
                <label className="lbl" htmlFor="seed">Seed keyword</label>
                <input id="seed" className="in w-full"
                  placeholder="e.g. dentist seo" value={keyword} onChange={(e) => setKeyword(e.target.value)} maxLength={80} autoFocus
                />
              </div>
              <LocationPicker countries={countries} country={country} onCountry={setCountry} region={region} onRegion={setRegion}
                city={city} onCity={setCity} languages={languages} language={language} onLanguage={setLanguage} />
              <Popover align="right" label="Options" size="lg">
                <div className="w-64 space-y-3 p-1 text-sm text-fg-2">
                  <label className="flex items-center justify-between">Max keywords
                    <select className="sel sm" value={limit} onChange={(e) => setLimit(Number(e.target.value))}>
                      {[50, 100, 200, 500, 1000].map((n) => <option key={n}>{n}</option>)}
                    </select>
                  </label>
                  <label className="flex items-center justify-between">Related depth
                    <select className="sel sm" value={depth} onChange={(e) => setDepth(Number(e.target.value))}>
                      {[1, 2, 3, 4].map((n) => <option key={n}>{n}</option>)}
                    </select>
                  </label>
                  <label className="flex items-center gap-2"><input type="checkbox" checked={serpInfo} onChange={(e) => setSerpInfo(e.target.checked)} /> Include SERP features</label>
                  <label className="flex items-center gap-2"><input type="checkbox" checked={clickstream} onChange={(e) => setClickstream(e.target.checked)} /> Clickstream data (doubles cost)</label>
                </div>
              </Popover>
              <button className="pill" disabled={!params || loading}>
                <Search sm /> {loading ? "Searching…" : "Search"}
              </button>
            </form>
            {(estimate || (country && !country.labs) || regionLoc) && (
              <div className="mt-[18px] flex flex-wrap items-center gap-x-5 gap-y-1.5 border-t border-line pt-4 text-[13px] text-fg-2">
                {estimate && (
                  <span className="inline-flex items-center" title={estimate.parts.map((p) => `${p.label}: ${fmtUsd(p.usd)}`).join("\n") + "\n" + estimate.note}>
                    <i className="mr-2 inline-block h-2 w-2 rounded-full bg-good shadow-[0_0_0_3px_var(--good-soft)]" />
                    Estimated cost&nbsp;<b className="text-fg">~{fmtUsd(estimate.total_usd)}</b>&nbsp;(free if cached)
                    {estimate.spent_today_usd + estimate.total_usd > estimate.cap_usd && estimate.cap_usd > 0 && <b className="ml-1.5 text-bad">over today's cap</b>}
                  </span>
                )}
                {country && !country.labs && <span className="text-warn">{flag(country.iso)} DataForSEO Labs has no data for {country.name}; using Google Ads ideas (no KD or SERP features).</span>}
                {regionLoc && <span>Regional volume for <b className="text-fg">{regionLoc.full_name}</b> will be added from Google Ads.</span>}
              </div>
            )}
          </section>

          {error && <div className="rounded-xl bg-bad-soft px-4 py-3 text-sm text-fg"><b className="text-bad">Error: </b>{error}</div>}

          {/* Tabs */}
          {result && (
            <>
              {result.meta.from_history && entry && (
                <div className="past">
                  <b className="text-fg">Past search from {fmtDay(entry.created_at)}</b>
                  <span>{result.meta.source === "labs" ? "DataForSEO Labs" : "Google Ads"} · fetched {relativeAge(result.meta.fetched_at)}{relativeAge(result.meta.fetched_at) === "today" ? "" : " ago"} · {result.meta.cost_usd > 0 ? `cost ${fmtUsd(result.meta.cost_usd)} then` : "came from the cache"}</span>
                  {entry.cache_expired && <span className="tag t-warn">Cache expired</span>}
                  {entry.imported && <span className="tag t-violet">Imported</span>}
                  <span>Opening this was free.</span>
                  <a className="link ml-auto" href="#history">All past searches</a>
                </div>
              )}
              <div className="-mt-1 flex flex-wrap items-center gap-3">
                <div className="seg">
                  {[["All", false], ["Questions", true]].map(([label, q]) => (
                    <button key={label as string} className={questions === q ? "on" : ""}
                      onClick={() => void switchMode(mode, q as boolean)}>{label as string}</button>
                  ))}
                </div>
                <div className="seg">
                  {MODES.map((m) => (
                    <button key={m.key} title={m.hint} disabled={questions && m.key !== "broad"}
                      className={!questions && mode === m.key ? "on" : entry?.cache_expired && !entry.tabs.includes(m.key) ? "nf" : ""}
                      onClick={() => void switchMode(m.key, false)}>{m.label}</button>
                  ))}
                </div>
                {canAddRegional && (
                  <button className="ghost reg" onClick={addRegional} disabled={loading}>
                    Add volume for {regionLoc!.name}
                  </button>
                )}
              </div>

              <FiltersBar f={filters} onChange={setFilters} showExactPhrase={effectiveMode !== "related" && effectiveMode !== "ideas"} />

              <div className="flex items-start gap-4">
                <GroupSidebar rows={rows} seed={result.meta.seed} active={filters.group} onSelect={(g) => setFilters({ ...filters, group: g })} />
                <section className="card min-w-0 flex-1 overflow-hidden">
                  <div className="flex flex-wrap items-center gap-x-7 gap-y-3 border-b border-line px-5 py-4">
                    <div><span className="block text-xs text-fg-3">Keywords</span>
                      <span className="text-xl font-semibold tabular-nums tracking-tight">{fmtInt(filtered.length)}{filtered.length !== rows.length && <small className="text-[13px] font-normal text-fg-3"> of {fmtInt(rows.length)}</small>}</span></div>
                    <div><span className="block text-xs text-fg-3">Total volume</span><span className="text-xl font-semibold tabular-nums tracking-tight">{fmtInt(totalVol)}</span></div>
                    <div><span className="block text-xs text-fg-3">Average KD</span><span className="text-xl font-semibold tabular-nums tracking-tight">{avgKd == null ? "–" : `${avgKd}%`}</span></div>
                    <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
                      <button className={btn} title="Copy keyword column" onClick={() => copyText(exportRows.map((r) => r.keyword).join("\n")).then(() => notify(`Copied ${exportRows.length} keywords`))}>Copy keywords</button>
                      <button className={btn} title="Tab separated, pastes into Excel / Sheets" onClick={() => copyText(toTsv(exportRows, exportOpts)).then(() => notify(`Copied ${exportRows.length} rows`))}>Copy table</button>
                      <button className={btn} onClick={() => downloadCsv(`${exportName()}.csv`, toCsv(exportRows, exportOpts))}>Export CSV{selectedRows.length ? " (selected)" : ""}</button>
                      <SaveToList rows={selectedRows} onSaved={() => setListsVersion((v) => v + 1)} notify={notify} />
                      <button className={btn} title="Fetch fresh data from DataForSEO (costs money)" disabled={loading}
                        onClick={() => { if (window.confirm(`Refresh from DataForSEO? Estimated ${fmtUsd(result.meta.estimate.total_usd)}.`)) runSearch({ ...params!, keyword: result.meta.seed, search_id: entry?.id ?? null }, true); }}><Refresh /> Refresh</button>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-surface-2 px-5 py-2.5 text-[12.5px] text-fg-3">
                    <span title={result.meta.fetched_at ?? ""}>
                      {result.meta.source === "labs" ? "DataForSEO Labs" : "Google Ads"} · fetched {relativeAge(result.meta.fetched_at)}{relativeAge(result.meta.fetched_at) === "today" ? "" : " ago"} · {result.meta.cached ? "cached" : fmtUsd(result.meta.cost_usd)}
                    </span>
                    {selectedRows.length > 0 && <span className="font-medium text-blue">{selectedRows.length} selected · <button className="cursor-pointer underline" onClick={() => setSelection({})}>clear</button></span>}
                  </div>
                  <KeywordTable rows={filtered as KeywordRow[]} regionLabel={regionLabel} selection={selection} onSelection={setSelection} />
                </section>
              </div>
            </>
          )}

          {!result && !loading && !error && (
            <div className="card flex flex-col items-center gap-2 px-6 py-14 text-center text-fg-2">
              <span className="grid h-12 w-12 place-items-center rounded-xl bg-blue-soft text-blue"><Search /></span>
              <span className="mt-1 font-medium text-fg">Enter a seed keyword and pick a country to find keyword ideas.</span>
              <span className="text-[13px] text-fg-3">Pick a state or city to add Google Ads regional search volume next to the national numbers.</span>
            </div>
          )}
          </>}
        </div>
      </div>

      <ListsPanel open={listsOpen} onClose={() => setListsOpen(false)} version={listsVersion} notify={notify} />
      {toast && <div className="toast" role="status">{toast}</div>}
    </div>
  );
}
