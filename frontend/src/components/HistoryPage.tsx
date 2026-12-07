import { useEffect, useState } from "react";
import { api } from "../api";
import type { HistoryEntry, HistoryList, Mode } from "../types";
import { flag } from "./LocationPicker";
import { fmtInt, fmtUsd, relativeAge } from "../lib/format";
import { Search, Star } from "./Icons";

export const MODE_LABEL: Record<Mode, string> = {
  broad: "Broad", phrase: "Phrase", related: "Related", ideas: "Ideas", questions: "Questions",
};

const fmtDate = (iso: string | null) =>
  iso ? new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "–";
const fmtMb = (b: number) => (b < 1e6 ? `${Math.max(1, Math.round(b / 1e3))} KB` : `${(b / 1e6).toFixed(1)} MB`);

interface Props {
  notify: (m: string) => void;
  /** Fetch fresh data for a past search (paid); the old entry is kept. */
  onRefresh: (e: HistoryEntry) => void;
}

export function HistoryPage({ notify, onRefresh }: Props) {
  const [data, setData] = useState<HistoryList | null>(null);
  const [q, setQ] = useState("");
  const [country, setCountry] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [pinned, setPinned] = useState(false);
  const [confirm, setConfirm] = useState<number | null>(null);
  const [renaming, setRenaming] = useState<{ id: number; text: string } | null>(null);
  const [error, setError] = useState("");

  const load = () => {
    const p: Record<string, string> = {};
    if (q.trim()) p.q = q.trim();
    if (country) p.country = country;
    if (from) p.date_from = from;
    if (to) p.date_to = to;
    if (pinned) p.pinned = "true";
    api.searches(p).then((d) => { setData(d); setError(""); }).catch((e) => setError((e as Error).message));
  };
  useEffect(() => { const t = window.setTimeout(load, 200); return () => window.clearTimeout(t); }, [q, country, from, to, pinned]); // eslint-disable-line react-hooks/exhaustive-deps

  const patch = async (id: number, body: { label?: string; pinned?: boolean }) => {
    try { await api.patchSearch(id, body); load(); } catch (e) { notify((e as Error).message); }
  };
  const remove = async (id: number) => {
    try { await api.deleteSearch(id); setConfirm(null); load(); notify("Past search deleted"); } catch (e) { notify((e as Error).message); }
  };
  const saveLabel = () => { if (renaming) { void patch(renaming.id, { label: renaming.text }); setRenaming(null); } };

  const rows = data?.searches ?? [];
  const spent = rows.reduce((s, r) => s + r.cost_usd, 0);

  return (
    <>
      <section className="card px-7 py-6">
        <p className="eyebrow">Past searches</p>
        <h1 className="text-[26px] font-semibold tracking-tight">Every search is saved</h1>
        <p className="mt-1.5 max-w-[70ch] text-fg-2">
          Open any search exactly as it was, with no new DataForSEO call and no cost. Refresh fetches new data at the shown
          estimate and keeps the old results as their own entry.
        </p>
        <div className="mt-5 grid grid-cols-2 gap-3 lg:grid-cols-[minmax(0,5fr)_minmax(0,3fr)_minmax(0,2fr)_minmax(0,2fr)]">
          <div className="col-span-2 flex flex-col gap-1.5 lg:col-span-1"><label className="lbl" htmlFor="hq">Search</label>
            <input id="hq" className="in" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Seed keyword or label" /></div>
          <div className="flex flex-col gap-1.5"><label className="lbl" htmlFor="hc">Country</label>
            <select id="hc" className="sel" value={country} onChange={(e) => setCountry(e.target.value)}>
              <option value="">All countries</option>
              {data?.countries.map((c) => <option key={c.iso} value={c.iso}>{flag(c.iso)} {c.name}</option>)}
            </select></div>
          <div className="flex flex-col gap-1.5"><label className="lbl" htmlFor="hf">From</label>
            <input id="hf" className="in" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></div>
          <div className="flex flex-col gap-1.5"><label className="lbl" htmlFor="ht">To</label>
            <input id="ht" className="in" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></div>
        </div>
        <label className="mt-3.5 flex w-fit items-center gap-2 text-sm text-fg-2">
          <input type="checkbox" checked={pinned} onChange={(e) => setPinned(e.target.checked)} /> Pinned only
        </label>
      </section>

      {error && <div className="rounded-xl bg-bad-soft px-4 py-3 text-sm text-fg"><b className="text-bad">Error: </b>{error}</div>}

      <section className="card overflow-hidden">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-1 border-b border-line px-5 py-3.5 text-[13px] text-fg-3">
          <span><b className="font-semibold text-fg">{rows.length}</b> searches</span>
          <span><b className="font-semibold text-fg">{fmtUsd(spent)}</b> spent on them</span>
          <span className="ml-auto">Pinned first, then last opened</span>
        </div>
        <div className="overflow-x-auto">
          <table className="kt ht">
            <thead><tr>
              <th className="w-8" aria-label="Pinned" /><th>Seed keyword</th><th>Market</th><th>Tabs saved</th>
              <th className="r">Keywords</th><th className="r">Total volume</th><th className="r">Cost</th><th>Data</th><th />
            </tr></thead>
            <tbody>
              {data && rows.length === 0 && (
                <tr><td colSpan={9} className="!py-12 text-center text-fg-2">
                  <span className="inline-flex items-center gap-2"><Search sm />
                    {q || country || from || to || pinned ? "No past searches match." : "No searches yet. Every search you run will be saved here."}
                    <a className="link" href="#search">Start a search</a></span>
                </td></tr>
              )}
              {rows.map((r) => (
                <tr key={r.id}>
                  <td><button className={`pin ${r.pinned ? "on" : ""}`} onClick={() => void patch(r.id, { pinned: !r.pinned })}
                    aria-label={`${r.pinned ? "Unpin" : "Pin"} ${r.seed}`} title={r.pinned ? "Unpin" : "Pin to the top"}><Star on={r.pinned} /></button></td>
                  <td className="min-w-44">
                    {renaming?.id === r.id ? (
                      <form className="flex items-center gap-2" onSubmit={(e) => { e.preventDefault(); saveLabel(); }}>
                        <input className="in sm w-44" autoFocus value={renaming.text} maxLength={120} placeholder="Label, e.g. client name"
                          onChange={(e) => setRenaming({ id: r.id, text: e.target.value })} onKeyDown={(e) => e.key === "Escape" && setRenaming(null)} />
                        <button className="link">Save</button>
                      </form>
                    ) : (
                      <>
                        <a className="font-semibold text-fg hover:text-blue" href={`#search/${r.id}`}>{r.seed}</a>
                        {r.label && <span className="block text-[12.5px] text-fg-3">{r.label}</span>}
                      </>
                    )}
                  </td>
                  <td>{flag(r.country.iso ?? "")} {r.country.name ?? r.country.location_code}
                    <span className="block text-[12.5px] text-fg-3">
                      {r.region?.name ? `${r.region.name.split(",")[0]} · ` : ""}{r.language.name ?? r.language.code.toUpperCase()}
                    </span></td>
                  <td><div className="flex max-w-56 flex-wrap gap-1">
                    {r.tabs.map((t) => <span key={t} className="tag">{MODE_LABEL[t] ?? t}</span>)}
                    {r.has_regional && <span className="tag t-blue">Regional</span>}
                  </div></td>
                  <td className="r">{fmtInt(r.keyword_count)}</td>
                  <td className="r">{fmtInt(r.total_volume)}</td>
                  <td className="r">{r.cost_usd > 0 ? fmtUsd(r.cost_usd) : "Free (cache)"}</td>
                  <td title={r.fetched_at ?? ""}>{fmtDate(r.fetched_at ?? r.created_at)}
                    <span className="block text-[12.5px] text-fg-3">{relativeAge(r.fetched_at)}{relativeAge(r.fetched_at) === "today" ? "" : " ago"}</span>
                    {(r.cache_expired || r.imported) && <div className="mt-1 flex gap-1">
                      {r.cache_expired && <span className="tag t-warn" title={`Older than the ${data?.cache_ttl_days ?? 30} day cache: Refresh or new tabs cost money`}>Cache expired</span>}
                      {r.imported && <span className="tag t-violet" title="Rebuilt from the API cache of searches made before history existed">Imported</span>}
                    </div>}
                  </td>
                  <td className="acts">
                    <a className="link" href={`#search/${r.id}`}>Open</a>
                    <button className="link" onClick={() => onRefresh(r)} title="Fetch new data with the same inputs; these results are kept">Refresh</button>
                    <button className="link !text-fg-3" onClick={() => setRenaming({ id: r.id, text: r.label })}>Rename</button>
                    {confirm === r.id
                      ? <><button className="link danger" onClick={() => void remove(r.id)}>Delete for good</button><button className="link" onClick={() => setConfirm(null)}>Keep</button></>
                      : <button className="link danger" onClick={() => setConfirm(r.id)} aria-label={`Delete ${r.seed}`}>Delete</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {data && (
          <div className="flex flex-wrap justify-between gap-2 px-5 py-3 text-[12.5px] text-fg-3">
            <span>History uses {fmtMb(data.history_bytes)} of the {fmtMb(data.db_bytes)} database. The API cache uses most of the rest.</span>
          </div>
        )}
      </section>
    </>
  );
}
