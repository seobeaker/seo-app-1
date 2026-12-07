import { useEffect, useRef, useState, type ReactNode } from "react";
import { Chevron } from "./Icons";

export function Popover({ label, active, children, align = "left", size }: { label: ReactNode; active?: boolean; children: ReactNode; align?: "left" | "right"; size?: "lg" | "sm" }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const close = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", esc); };
  }, []);
  return (
    <div className="relative" ref={ref}>
      <button type="button" className={`ghost ${size ?? ""} ${active ? "act" : ""}`} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        {label}
        <Chevron />
      </button>
      {open && (
        <div className={`menu absolute z-30 mt-2 min-w-56 ${align === "right" ? "right-0" : "left-0"}`}>
          {children}
        </div>
      )}
    </div>
  );
}
