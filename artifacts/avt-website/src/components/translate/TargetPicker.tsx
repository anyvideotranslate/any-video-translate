import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { languageOptionLabel } from "@/lib/language-label";
import type { Lang } from "@/lib/jobs";
import { LANGUAGE_GROUPS, languageGroup } from "@workspace/api-client-react/language-groups";

export const TAUPE = "#9C8B7A";

function Label({ l }: { l: Lang }) {
  return (
    <>
      <span>{languageOptionLabel(l)}</span>
      {!l.voiceAvailable && <span style={{ color: TAUPE, fontWeight: 500 }}> (Subtitles only)</span>}
    </>
  );
}

/** Accessible single-select listbox: taupe suffix lives inside each item, keyboard and touch friendly. */
export default function TargetPicker({ id, value, languages, disabled, onChange }: {
  id: string; value: string; languages: Lang[]; disabled?: boolean; onChange: (code: string) => void;
}) {
  languages = LANGUAGE_GROUPS.flatMap(group => languages.filter(l => languageGroup(l.code) === group));
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const typed = useRef({ text: "", at: 0 });
  const uid = useId();
  const selected = languages.findIndex((l) => l.code === value);
  const current = languages[selected];

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent | TouchEvent) => { if (root.current && !root.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", away); document.addEventListener("touchstart", away);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("touchstart", away); };
  }, [open]);
  useEffect(() => { if (open) list.current?.querySelector<HTMLElement>(`[data-i="${active}"]`)?.scrollIntoView?.({ block: "nearest" }); }, [open, active]);

  const show = () => { setActive(Math.max(0, selected)); setOpen(true); };
  const choose = (i: number) => { const l = languages[i]; if (l) onChange(l.code); setOpen(false); };
  const onKey = (e: KeyboardEvent) => {
    if (disabled) return;
    const last = languages.length - 1;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) return show();
      setActive((a) => Math.min(last, Math.max(0, a + (e.key === "ArrowDown" ? 1 : -1))));
    } else if (e.key === "Home" || e.key === "End") {
      if (open) { e.preventDefault(); setActive(e.key === "Home" ? 0 : last); }
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      if (open) choose(active); else show();
    } else if (e.key === "Escape") {
      if (open) { e.preventDefault(); setOpen(false); }
    } else if (e.key === "Tab") {
      setOpen(false);
    } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey) {
      const now = Date.now();
      typed.current = { text: (now - typed.current.at > 700 ? "" : typed.current.text) + e.key.toLowerCase(), at: now };
      const i = languages.findIndex((l) => l.name.toLowerCase().startsWith(typed.current.text));
      if (i >= 0) { if (!open) setOpen(true); setActive(i); }
    }
  };

  return (
    <div ref={root} style={{ position: "relative" }}>
      <button type="button" id={id} className="avt-select" role="combobox" aria-haspopup="listbox" aria-expanded={open} aria-controls={`${uid}-list`}
        aria-activedescendant={open ? `${uid}-o${active}` : undefined} disabled={disabled}
        onClick={() => (open ? setOpen(false) : show())} onKeyDown={onKey}
        style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, textAlign: "left", cursor: "pointer", height: "auto", minHeight: 52, padding: "8px 14px" }}>
        <span data-testid="target-current" style={{ flex: "1 1 auto", minWidth: 0, overflowWrap: "anywhere", wordBreak: "break-word", whiteSpace: "normal", lineHeight: 1.3, paddingRight: 4 }}>{current ? <Label l={current} /> : "Choose a language"}</span>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flex: "0 0 16px", marginLeft: 4 }}><path d="M6 9l6 6 6-6" /></svg>
      </button>
      {open && (
        <ul ref={list} id={`${uid}-list`} role="listbox" aria-label="Translate into" tabIndex={-1}
          style={{ position: "absolute", zIndex: 30, left: 0, right: 0, top: "calc(100% + 6px)", margin: 0, padding: 6, listStyle: "none", maxHeight: 320, overflowY: "auto", background: "#fff", border: "1px solid #ECE4D9", borderRadius: 14, boxShadow: "0 12px 32px rgba(36,23,58,0.16)" }}>
          {languages.map((l, i) => (
            <li key={l.code} role="presentation">
            {(i === 0 || languageGroup(languages[i - 1].code) !== languageGroup(l.code)) &&
              <div style={{padding:"12px 12px 4px",fontSize:12,fontWeight:700,color:TAUPE}}>{languageGroup(l.code)}</div>}
            <div id={`${uid}-o${i}`} data-i={i} role="option" aria-selected={l.code === value}
              onMouseEnter={() => setActive(i)} onMouseDown={(e) => e.preventDefault()} onClick={() => choose(i)}
              style={{ minHeight: 44, padding: "8px 12px", borderRadius: 10, display: "flex", alignItems: "center", cursor: "pointer", fontSize: 16, fontWeight: l.code === value ? 700 : 600, overflowWrap: "anywhere", background: i === active ? "#FCEBCB" : "transparent", color: "#24173A" }}>
              <span><Label l={l} /></span>
            </div></li>
          ))}
        </ul>
      )}
    </div>
  );
}
