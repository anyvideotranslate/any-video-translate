import { useEffect, useId, useRef, useState } from "react";

export type SubOption = { key: string; label: string; hint?: string };

export default function SubtitleDownloadMenu({ options, busyKey, disabled, onPick }: {
  options: SubOption[]; busyKey: string | null; disabled: boolean; onPick: (key: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const menuId = useId();
  const busyOpt = options.find((o) => o.key === busyKey);
  useEffect(() => { if (disabled) setOpen(false); }, [disabled]);
  useEffect(() => {
    if (!open) return;
    wrap.current?.querySelector<HTMLButtonElement>("[role=menuitem]")?.focus();
    const down = (e: MouseEvent | TouchEvent) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") { setOpen(false); trigger.current?.focus(); return; }
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        const items = Array.from(wrap.current?.querySelectorAll<HTMLButtonElement>("[role=menuitem]") ?? []);
        const i = items.indexOf(document.activeElement as HTMLButtonElement);
        items[(i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus(); e.preventDefault();
      }
    };
    document.addEventListener("mousedown", down); document.addEventListener("touchstart", down); document.addEventListener("keydown", key);
    return () => { document.removeEventListener("mousedown", down); document.removeEventListener("touchstart", down); document.removeEventListener("keydown", key); };
  }, [open]);
  return (
    <div ref={wrap} style={{ position: "relative", alignSelf: "flex-start" }}
      onBlur={(e) => { const next = e.relatedTarget as Node | null; if (next && !wrap.current?.contains(next)) setOpen(false); }}>
      <button ref={trigger} type="button" className="avt-btn" style={{ width: "100%" }} disabled={disabled}
        aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined} data-testid="subtitle-download-trigger"
        onClick={() => setOpen((v) => !v)}>{busyOpt ? "Preparing..." : "Download subtitles"}<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true" style={{ marginLeft: 8 }}><path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg></button>
      {open && (
        <div id={menuId} role="menu" aria-label="Subtitle format"
          style={{ position: "absolute", top: "100%", left: 0, zIndex: 20, marginTop: 4, minWidth: 220, padding: 6, borderRadius: 14, background: "#FFFDF9", border: "1px solid #ECE4D9", boxShadow: "0 10px 28px rgba(36,23,58,0.16)", display: "flex", flexDirection: "column", gap: 2 }}>
          {options.map((o) => (
            <button key={o.key} type="button" role="menuitem" data-testid={`subtitle-download-${o.key}`}
              disabled={disabled} onClick={() => { if (disabled) return; setOpen(false); trigger.current?.focus(); onPick(o.key); }}
              style={{ textAlign: "left", background: "none", border: 0, borderRadius: 10, padding: "8px 10px", minHeight: 44, font: "inherit", cursor: "pointer", color: "#24173A" }}
              onMouseEnter={(e) => (e.currentTarget.style.background = "#F4EEE6")} onMouseLeave={(e) => (e.currentTarget.style.background = "none")}
              onFocus={(e) => (e.currentTarget.style.background = "#F4EEE6")} onBlur={(e) => (e.currentTarget.style.background = "none")}>
              <span style={{ display: "block", fontSize: 14, fontWeight: 700 }}>{o.label}</span>
              {o.hint && <span style={{ display: "block", fontSize: 12, color: "#6B6274" }}>{o.hint}</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
