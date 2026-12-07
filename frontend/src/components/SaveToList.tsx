import { useEffect, useState } from "react";
import { api } from "../api";
import type { KeywordRow, SavedList } from "../types";
import { Popover } from "./Popover";

export function SaveToList({ rows, onSaved, notify }: { rows: KeywordRow[]; onSaved: () => void; notify: (m: string) => void }) {
  const [lists, setLists] = useState<SavedList[]>([]);
  const [name, setName] = useState("");
  useEffect(() => { api.lists().then(setLists).catch(() => {}); }, [rows.length]);

  const save = async (id: number, listName: string) => {
    try {
      const r = await api.addToList(id, rows);
      notify(`Saved ${r.added} keywords to "${listName}"`);
      onSaved();
      api.lists().then(setLists);
    } catch (e) { notify((e as Error).message); }
  };

  return (
    <Popover align="right" size="sm" label={<span>Save to list{rows.length ? ` (${rows.length})` : ""}</span>}>
      <div className="w-60 space-y-2 text-sm">
        {!rows.length && <p className="px-1 text-fg-3">Select keywords first.</p>}
        {rows.length > 0 && (
          <>
            {lists.map((l) => (
              <button key={l.id} type="button" className="opt" onClick={() => save(l.id, l.name)}>
                <span>{l.name}</span><span className="tabular-nums text-fg-3">{l.count}</span>
              </button>
            ))}
            <form className="flex gap-2 border-t border-line px-1 pt-2.5" onSubmit={async (e) => {
              e.preventDefault();
              if (!name.trim()) return;
              const l = await api.createList(name.trim());
              setName("");
              await save(l.id, l.name);
            }}>
              <input className="in sm flex-1" placeholder="New list name" value={name} onChange={(e) => setName(e.target.value)} />
              <button className="pill sm">Add</button>
            </form>
          </>
        )}
      </div>
    </Popover>
  );
}
