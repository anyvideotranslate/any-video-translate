import { useEffect, useRef, useState, type ReactNode } from "react";
import { ApiError, type Api } from "@/lib/api";
import { withTimeout, type SubtitleStyleValue } from "@/components/translate/SubtitleStyle";

/** True only on a desktop browser: fine pointer + hover, no mobile UA, and not a phone in landscape. */
export function isDesktopBrowser(): boolean {
  if (typeof window === "undefined") return false;
  const ua = navigator.userAgent || "";
  const uaMobile = (navigator as Navigator & { userAgentData?: { mobile?: boolean } }).userAgentData?.mobile === true
    || /Android|iPhone|iPad|iPod|Mobile|Silk|Kindle|Opera Mini|IEMobile/i.test(ua)
    || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  const fine = window.matchMedia?.("(pointer: fine) and (hover: hover)").matches ?? false;
  const shortSide = Math.min(window.screen?.width ?? 0, window.screen?.height ?? 0);
  return !uaMobile && fine && shortSide >= 600;
}
export function useDesktopBrowser() {
  const [d, setD] = useState(isDesktopBrowser);
  useEffect(() => {
    const m = window.matchMedia?.("(pointer: fine) and (hover: hover)");
    const f = () => setD(isDesktopBrowser());
    m?.addEventListener?.("change", f); window.addEventListener("resize", f);
    return () => { m?.removeEventListener?.("change", f); window.removeEventListener("resize", f); };
  }, []);
  return d;
}

type RenderStatus = { render_id: string; status: "rendering" | "ready" | "failed"; error?: string; progress?: number; timeout_seconds?: number; attempt?: number };

const REQUEST_MS = 20_000;
const DOWNLOAD_MS = 180_000;
const SLOW = "The subtitled video is taking longer than expected. Please try again.";
/** Includes response-body transfer in the deadline, not only response headers. */
export async function downloadMediaBlob(url: string): Promise<Blob> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), DOWNLOAD_MS);
  try {
    const response = await fetch(url, { credentials: "include", signal: ctrl.signal });
    if (!response.ok) throw new ApiError(response.status, `Download failed (${response.status}).`);
    return await response.blob();
  } catch (error) {
    if ((error as Error).name === "AbortError") throw new Error("The download took too long. Check your connection and retry.");
    throw error;
  } finally { clearTimeout(timer); }
}
/** Reuses prepared output, or waits for a free encoder with duration-scaled limits. */
export async function renderSubtitledVideo(api: Api, token: () => Promise<string | null>, id: string, style: SubtitleStyleValue, isCurrent: () => boolean, duration = 0, onProgress?: (percent: number) => void): Promise<Blob> {
  const base = `/api/translation/jobs/${encodeURIComponent(id)}/subtitle-renders`;
  const started = Date.now();
  let limit = (Math.max(300, duration * 6 + 120) * 2 + 600) * 1000;
  const left = () => limit - (Date.now() - started);
  const bounded = <T,>(p: Promise<T>) => withTimeout(p, REQUEST_MS, "Checking subtitle progress took too long. Check your connection and retry.");
  let r = await bounded(api<RenderStatus>(base, { method: "POST", json: { position: style.position, size: style.size } }));
  if (r.timeout_seconds) limit = Math.max(limit, r.timeout_seconds * 1000);
  onProgress?.(r.status === "ready" ? 100 : r.progress ?? 0);
  while (r.status === "rendering") {
    if (!isCurrent()) throw new Error("Your account changed before the file could be downloaded.");
    if (left() <= 0) throw new Error(SLOW);
    await new Promise((res) => setTimeout(res, Math.min(2000, Math.max(0, left()))));
    if (left() <= 0) throw new Error(SLOW);
    r = await bounded(api<RenderStatus>(`${base}/${encodeURIComponent(r.render_id)}`));
    onProgress?.(r.status === "ready" ? 100 : r.progress ?? 0);
  }
  if (r.status !== "ready") throw new Error(r.error || "The subtitled video could not be made. Please try again.");
  const t = await withTimeout(token(), REQUEST_MS, "Sign in again and retry.");
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), DOWNLOAD_MS);
  try {
    const res = await fetch(`${base}/${encodeURIComponent(r.render_id)}/download`, { headers: t ? { Authorization: `Bearer ${t}` } : {}, credentials: "include", signal: ctrl.signal });
    if (!res.ok) throw new ApiError(res.status, `Could not download the video with subtitles (${res.status}).`);
    const blob = await res.blob();
    if (!isCurrent()) throw new Error("Your account changed before the file could be downloaded.");
    return new Blob([blob], { type: "video/mp4" });
  } catch (e) {
    if ((e as Error).name === "AbortError") throw new Error("The download took too long. Check your connection and retry.");
    throw e;
  } finally { clearTimeout(timer); }
}

export const Icon = {
  video: <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="5" width="13" height="14" rx="2" /><path d="M16 10l5-3v10l-5-3z" /></svg>,
  audio: <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9 18V5l11-2v13" /><circle cx="6" cy="18" r="3" /><circle cx="17" cy="16" r="3" /></svg>,
  subs: <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M7 13h4M13 13h4M7 16h10" /></svg>,
  text: <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" /><path d="M14 3v6h6M8 13h8M8 17h6" /></svg>,
  srt: <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M3 9h18M8 4v5M16 4v5M8 14h8" /></svg>,
};

export type DlOption = { key: string; icon: ReactNode; label: string; hint: string; onChangeStyle?: () => void };

export default function DownloadMenu({ options, busyLabel, disabled, onPick }: { options: DlOption[]; busyLabel: string | null; disabled: boolean; onPick: (k: string) => void }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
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
    <div ref={wrap} style={{ position: "relative", display: "contents" }}>
      <button ref={trigger} type="button" className="avt-dl" disabled={disabled} aria-haspopup="menu" aria-expanded={open} data-testid="download-trigger" onClick={() => setOpen((v) => !v)}>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 4v11M7 10l5 5 5-5M5 20h14" /></svg>
        {busyLabel ?? "Download"}
        {!busyLabel && <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>}
      </button>
      {open && (
        <div role="menu" aria-label="Download options" className="avt-dmenu">
          {options.map((o) => (
            <div key={o.key} className="avt-dopt">
              <button type="button" role="menuitem" data-testid={`download-${o.key}`} onClick={() => { setOpen(false); trigger.current?.focus(); onPick(o.key); }}>
                <span className="avt-dico">{o.icon}</span>
                <span style={{ minWidth: 0 }}><b>{o.label}</b>{!o.onChangeStyle && <small>{o.hint}</small>}</span>
              </button>
              {o.onChangeStyle && <small className="avt-dsub">{o.hint} · <button type="button" role="menuitem" className="avt-cs" data-testid="change-style" aria-label="Change subtitle style" onClick={() => { setOpen(false); o.onChangeStyle?.(); }}>Change style</button></small>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
