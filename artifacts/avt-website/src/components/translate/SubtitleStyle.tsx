import { useEffect, useRef, useState } from "react";
import SubtitleSample, { preloadSample, type VideoGeometry } from "./SubtitleSample";

export type SubPosition = "bottom" | "middle";
export type SubSize = "small" | "medium" | "large";
export type SubtitleStyleValue = { position: SubPosition; size: SubSize };
export const DEFAULT_SUBTITLE_STYLE: SubtitleStyleValue = { position: "bottom", size: "medium" };
/** Burned-in text height as a share of the VIDEO height (matches the renderer). */
export const SUBTITLE_SIZE_RATIO: Record<SubSize, number> = { small: 0.035, medium: 0.045, large: 0.060 };

const KEY = (userId: string | null | undefined) => `avt:subtitle-style:${userId ?? "guest"}`;
const valid = (v: unknown): v is SubtitleStyleValue => {
  const o = v as SubtitleStyleValue | null;
  return !!o && (o.position === "bottom" || o.position === "middle") && (o.size === "small" || o.size === "medium" || o.size === "large");
};
/** Last style chosen by this user on this device (default Bottom · Medium). */
export function loadSubtitleStyle(userId: string | null | undefined): SubtitleStyleValue {
  try { const v = JSON.parse(localStorage.getItem(KEY(userId)) ?? "null"); return valid(v) ? v : DEFAULT_SUBTITLE_STYLE; } catch { return DEFAULT_SUBTITLE_STYLE; }
}
export function saveSubtitleStyle(userId: string | null | undefined, s: SubtitleStyleValue) {
  try { localStorage.setItem(KEY(userId), JSON.stringify(s)); } catch { /* private mode */ }
}
export function subtitleStyleLabel(s: SubtitleStyleValue) {
  return `${s.position === "bottom" ? "Bottom" : "Middle"} · ${s.size[0].toUpperCase()}${s.size.slice(1)}`;
}

/** Rejects after `ms` so no awaited token/fetch can stall past a deadline. */
export function withTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(message)), Math.max(0, ms));
    p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}

/**
 * Instant static sample atlas, rendered with the final video's fonts and layout.
 * No video decoding, auth or network work runs on a style change.
 */
export default function SubtitleStyleDialog({ initial, jobId, sampleEndpoint, languageCode = "en", geometry, onCancel, onApply, applyLabel = "Use this style" }: {
  initial?: SubtitleStyleValue; /** Actual video width/height; no frame is ever fetched. */ geometry?: VideoGeometry; jobId?: string | null; frameUrl?: string | null; sampleText?: string; languageCode?: string;
  onCancel: () => void; onApply: (s: SubtitleStyleValue) => void; applyLabel?: string; sampleEndpoint?: string;
}) {
  const [style, setStyle] = useState<SubtitleStyleValue>(initial ?? DEFAULT_SUBTITLE_STYLE);
  const dialog = useRef<HTMLDivElement | null>(null);
  const onCancelRef = useRef(onCancel); onCancelRef.current = onCancel;

  useEffect(() => { preloadSample(geometry, languageCode); }, [geometry, languageCode]);

  // Focus trap + Escape + return focus to the opener.
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    dialog.current?.focus();
    const k = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); onCancelRef.current(); return; }
      if (e.key !== "Tab" || !dialog.current) return;
      const items = Array.from(dialog.current.querySelectorAll<HTMLElement>("button:not([disabled]),[href],input,select,textarea,[tabindex]:not([tabindex='-1'])"));
      if (!items.length) return;
      const first = items[0], last = items[items.length - 1];
      if (e.shiftKey && (document.activeElement === first || document.activeElement === dialog.current)) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener("keydown", k);
    return () => { document.removeEventListener("keydown", k); if (opener && document.contains(opener)) opener.focus(); };
  }, []);

  const pill = (on: boolean, extra?: React.CSSProperties): React.CSSProperties => ({ flex: 1, minHeight: 44, borderRadius: 12, border: `1.5px solid ${on ? "#24173A" : "#ECE4D9"}`, background: on ? "#24173A" : "#fff", color: on ? "#FAF6F0" : "#24173A", font: "inherit", fontWeight: 700, cursor: "pointer", ...extra });
  return (
    <div className="avt-ss-dim" onMouseDown={(e) => { if (e.target === e.currentTarget) onCancel(); }}>
      <div ref={dialog} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="ss-title" className="avt-ss">
        <div className="avt-ss-grab" aria-hidden="true" />
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
          <h3 id="ss-title" style={{ margin: 0, fontSize: 20, fontWeight: 800 }}>Subtitle style</h3>
          <button type="button" aria-label="Close" onClick={onCancel} className="avt-ss-x">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
          </button>
        </div>
        <SubtitleSample style={style} languageCode={languageCode} geometry={geometry}
          sampleEndpoint={sampleEndpoint ?? (jobId ? `/api/translation/jobs/${encodeURIComponent(jobId)}/subtitle-sample` : undefined)} />
        <div className="avt-ss-lbl" id="ss-pos">POSITION</div>
        <div role="radiogroup" aria-labelledby="ss-pos" style={{ display: "flex", gap: 8 }}>
          {(["bottom", "middle"] as const).map((p) => <button key={p} type="button" role="radio" aria-checked={style.position === p} style={pill(style.position === p)} onClick={() => setStyle((s) => ({ ...s, position: p }))}>{p === "bottom" ? "Bottom" : "Middle"}</button>)}
        </div>
        <div className="avt-ss-lbl" id="ss-size">SIZE</div>
        <div role="radiogroup" aria-labelledby="ss-size" style={{ display: "flex", gap: 8 }}>
          {(["small", "medium", "large"] as const).map((z, i) => <button key={z} type="button" role="radio" aria-checked={style.size === z} style={pill(style.size === z, { fontSize: [12, 15, 19][i] })} onClick={() => setStyle((s) => ({ ...s, size: z }))}>{z[0].toUpperCase() + z.slice(1)}</button>)}
        </div>
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 10, marginTop: 18, flexWrap: "wrap" }}>
          <button type="button" className="avt-ss-btn" onClick={onCancel}>Cancel</button>
          <button type="button" className="avt-ss-btn primary" onClick={() => onApply(style)}>{applyLabel}</button>
        </div>
      </div>
    </div>
  );
}
