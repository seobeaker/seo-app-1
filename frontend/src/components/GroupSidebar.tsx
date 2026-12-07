import { useMemo, useState } from "react";
import type { KeywordRow } from "../types";
import { topicGroups } from "../lib/groups";
import { fmtInt } from "../lib/format";

export function GroupSidebar({ rows, seed, active, onSelect }: { rows: KeywordRow[]; seed: string; active: string | null; onSelect: (w: string | null) => void }) {
  const [by, setBy] = useState<"count" | "volume">("count");
  const groups = useMemo(() => {
    const g = topicGroups(rows, seed);
    return by === "volume" ? [...g].sort((a, b) => b.volume - a.volume) : g;
  }, [rows, seed, by]);
  const total = rows.reduce((s, r) => s + (r.search_volume ?? 0), 0);
  return (
    <aside className="card hidden w-56 shrink-0 overflow-hidden lg:block">
      <h2 className="px-[18px] pt-4 text-[15px] font-semibold">Topics</h2>
      <div className="seg m-3.5 flex h-9">
        {(["count", "volume"] as const).map((k) => (
          <button key={k} type="button" className={by === k ? "on" : ""}
            onClick={() => setBy(k)}>By {k === "count" ? "number" : "volume"}</button>
        ))}
      </div>
      <ul className="max-h-[70vh] overflow-auto px-2 pb-2.5 text-sm">
        <li>
          <button className={`opt ${active == null ? "font-semibold text-fg" : ""}`} onClick={() => onSelect(null)}>
            <span>All keywords</span><span className="tabular-nums">{by === "count" ? rows.length : fmtInt(total)}</span>
          </button>
        </li>
        {groups.map((g) => (
          <li key={g.word}>
            <button className={`opt ${active === g.word ? "on" : ""}`}
              onClick={() => onSelect(active === g.word ? null : g.word)}>
              <span className="truncate">{g.word}</span>
              <span className={`tabular-nums ${active === g.word ? "" : "text-fg-3"}`}>{by === "count" ? g.count : fmtInt(g.volume)}</span>
            </button>
          </li>
        ))}
        {!groups.length && <li className="px-3 py-2 text-fg-3">No groups yet</li>}
      </ul>
    </aside>
  );
}
