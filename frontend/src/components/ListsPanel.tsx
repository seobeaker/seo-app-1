import { useEffect, useState } from "react";
import { api } from "../api";
import type { KeywordRow, SavedList } from "../types";
import { copyText, downloadCsv, safeFilename, toCsv, toTsv } from "../lib/export";
import { fmtInt } from "../lib/format";

type Detail = SavedList & { items: (KeywordRow & { added_at: string })[] };

export function ListsPanel({ open, onClose, version, notify }: { open: boolean; onClose: () => void; version: number; notify: (m: string) => void }) {
  const [lists, setLists] = useState<SavedList[]>([]);
  const [detail, setDetail] = useState<Detail | null>(null);

  const load = () => api.lists().then(setLists).catch((e) => notify(e.message));
  useEffect(() => { if (open) load(); }, [open, version]); // eslint-disable-line react-hooks/exhaustive-deps

  const openList = (id: number) => api.getList(id).then(setDetail).catch((e) => notify(e.message));

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-black/25" onClick={onClose}>
      <div className="flex h-full w-full max-w-xl flex-col border-l border-line bg-surface shadow-pop" onClick={(e) => e.stopPropagation()}>
        <div className="flex h-16 items-center justify-between border-b border-line px-6">
          <h2 className="text-lg font-semibold tracking-tight">{detail ? <button className="link !text-base" onClick={() => setDetail(null)}>← Lists</button> : "Saved keyword lists"}</h2>
          <button className="grid h-9 w-9 cursor-pointer place-items-center rounded-full text-xl text-fg-3 hover:bg-surface-2 hover:text-fg" onClick={onClose} aria-label="Close">×</button>
        </div>
        {!detail && (
          <ul className="flex-1 overflow-auto">
            {lists.map((l) => (
              <li key={l.id} className="flex items-center justify-between border-b border-line px-6 py-3.5 hover:bg-surface-2">
                <button className="cursor-pointer text-left" onClick={() => openList(l.id)}>
                  <div className="font-medium text-blue">{l.name}</div>
                  <div className="text-xs text-fg-3">{l.count} keywords</div>
                </button>
                <button className="link danger !text-sm" onClick={async () => {
                  if (!window.confirm(`Delete list "${l.name}"?`)) return;
                  await api.deleteList(l.id); load();
                }}>Delete</button>
              </li>
            ))}
            {!lists.length && <li className="px-6 py-10 text-center text-fg-3">No lists yet. Select keywords in the table and use "Save to list".</li>}
          </ul>
        )}
        {detail && (
          <div className="flex flex-1 flex-col overflow-hidden">
            <div className="flex flex-wrap items-center gap-2 border-b border-line px-6 py-3.5">
              <span className="mr-auto font-medium">{detail.name} · {detail.items.length}</span>
              <button className="ghost sm" onClick={() => copyText(detail.items.map((i) => i.keyword).join("\n")).then(() => notify("Keywords copied"))}>Copy keywords</button>
              <button className="ghost sm" onClick={() => copyText(toTsv(detail.items)).then(() => notify("Table copied"))}>Copy table</button>
              <button className="ghost sm" onClick={() => downloadCsv(`${safeFilename(detail.name)}.csv`, toCsv(detail.items))}>CSV</button>
            </div>
            <ul className="flex-1 overflow-auto text-sm">
              {detail.items.map((i) => (
                <li key={i.keyword} className="flex items-center justify-between border-b border-line px-6 py-2.5">
                  <span>{i.keyword}</span>
                  <span className="flex items-center gap-3 tabular-nums text-fg-3">
                    {fmtInt(i.search_volume)}
                    <button className="cursor-pointer text-lg text-fg-3 hover:text-bad" title="Remove" onClick={async () => {
                      await api.removeFromList(detail.id, [i.keyword]); openList(detail.id);
                    }}>×</button>
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}
