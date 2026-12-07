import type { ReactNode } from "react";

// Same stroke icons as seo-app-3 / seo-app-4 (components/Icons.tsx there).
const I = ({ children, cls = "i" }: { children: ReactNode; cls?: string }) => (
  <svg className={cls} viewBox="0 0 24 24" aria-hidden="true">{children}</svg>
);

export const Flask = () => (
  <svg className="i" style={{ width: 28, height: 28 }} viewBox="0 0 24 24" aria-hidden="true">
    <path d="M9 3h6M10 3v6.5L4.6 19a1.4 1.4 0 0 0 1.2 2h12.4a1.4 1.4 0 0 0 1.2-2L14 9.5V3" />
    <path d="M7.5 15h9" />
    <circle cx="11" cy="17.5" r=".5" />
    <circle cx="13.5" cy="12.5" r=".4" />
  </svg>
);
export const Search = ({ sm }: { sm?: boolean }) => <I cls={sm ? "i sm" : "i"}><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></I>;
export const List = ({ sm }: { sm?: boolean }) => <I cls={sm ? "i sm" : "i"}><path d="M4 6h16M4 12h16M4 18h10" /></I>;
export const Sun = () => <I><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></I>;
export const Refresh = () => <I cls="i sm"><path d="M20 11a8 8 0 1 0-2.3 5.7" /><path d="M20 4v7h-7" /></I>;
export const Chevron = () => (
  <svg width="10" height="10" viewBox="0 0 10 10" className="ml-0.5 opacity-60" aria-hidden="true"><path d="M1 3l4 4 4-4" stroke="currentColor" fill="none" strokeWidth="1.5" /></svg>
);
export const History = ({ sm }: { sm?: boolean }) => <I cls={sm ? "i sm" : "i"}><path d="M3 12a9 9 0 1 0 3-6.7L3 8" /><path d="M3 3v5h5M12 7v5l3 2" /></I>;
export const Star = ({ on }: { on?: boolean }) => (
  <svg className="i sm" viewBox="0 0 24 24" aria-hidden="true" style={on ? { fill: "currentColor" } : undefined}>
    <path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z" />
  </svg>
);
