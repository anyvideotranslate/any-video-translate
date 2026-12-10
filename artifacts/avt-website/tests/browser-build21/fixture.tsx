// Isolated fixture: real UploadForm (uncertain source) and real Watch (download menu). All /api mocked in-page; no auth, no providers, no charges.
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Route } from "wouter";
import UploadForm from "@/components/translate/UploadForm";
import Watch from "@/pages/watch";
import type { Lang } from "@/lib/jobs";
import "@/index.css";

const ID = "a".repeat(32);
const LANGS: Lang[] = [
  { code: "en", name: "English", native: "English", region: "Europe", voiceAvailable: true },
  { code: "fr", name: "French", native: "Français", region: "Europe", voiceAvailable: true },
  { code: "ta", name: "Tamil", native: "தமிழ்", region: "Asia", voiceAvailable: true },
];
const cfg = { subs: true, audioOnly: false, uncertain: true, textStatus: 404, jobStatus: 200 };
const log = { prepares: [] as any[], quotes: [] as any[], jobs: 0, media: [] as string[], saved: [] as { name: string; type: string; text: string }[] };
const json = (b: unknown, status = 200, delay = 0) => new Promise<Response>((r) => setTimeout(() => r(new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } })), delay));
const exact = (b: any) => {
  const unsure = cfg.uncertain && b.source_lang === "auto";
  return { preparation_complete: true, requires_source_confirmation: unsure,
    source_candidates: unsure ? [{ code: "fr", probability: 0.46 }, { code: "xx", probability: 0.3 }, { code: "en", probability: 0.21 }, { code: "ta", probability: 0.09 }, { code: "fr", probability: 0.01 }] : undefined,
    detected_language: unsure ? null : b.source_lang === "auto" ? "en" : b.source_lang,
    minutes: 40, multiplier: 1, duration_sec: 40, available: 276, unlimited: false, can_translate: true,
    source_lang: b.source_lang, target_lang: b.target_lang, subtitles_only: !!b.subtitles_only, add_subtitles: !!b.add_subtitles, has_video: true, has_audio: true };
};
const transcript = [
  { start: 0, end: 2, text: "வணக்கம். நீங்கள் எப்படி", original: "Hi.", speaker: "A" },
  { start: 2, end: 4, text: "இருக்கிறீர்கள்?", original: "How are you?", speaker: "A" },
  { start: 4, end: 6, text: "नमस्ते। ठीक है", original: "Fine", speaker: "B" },
];
const job = () => ({ id: ID, job_id: ID, stage: "done", watched: true, filename: "clip.mp4", original_filename: "clip.mp4", target_lang: "ta", source_lang: "en",
  duration_sec: 6, expires_at: Date.now() / 1000 + 3600, add_subtitles: cfg.subs, subtitles_only: false, audio_only: cfg.audioOnly, transcript });
window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url.startsWith("blob:")) return (globalThis as any).__origFetch(input, init);
  if (url === "/api/languages") return json({ languages: LANGS });
  if (url.includes("/media-url")) {
    const kind = new URL(url, location.href).searchParams.get("kind") ?? "";
    log.media.push(kind);
    if (kind === "text" && cfg.textStatus !== 200) return json({ detail: "not found" }, cfg.textStatus);
    return json({ url: URL.createObjectURL(new Blob([`${kind}-bytes`])), expires_at: Date.now() / 1000 + 3600 });
  }
  if (url.includes(`/api/web/jobs/${ID}`)) return cfg.jobStatus === 200 ? json({ job: job() }) : json({ detail: "x" }, cfg.jobStatus);
  if (url.includes("/prepare")) { const b = JSON.parse(String(init?.body)); log.prepares.push(b); return json(exact(b), 200, 300); }
  if (/\/previews\/[^/]+\/quote/.test(url)) { const b = JSON.parse(String(init?.body)); log.quotes.push(b); return json(exact(b), 200, 300); }
  if (url.includes("/api/web/quote")) return json({ minutes: 40, multiplier: 1, available: 276, unlimited: false, can_translate: true });
  if (url.includes("upload-intents") || url.includes("/jobs")) { log.jobs++; return json({}, 500); }
  if (url.includes("/api/credits")) return json({ available: 276, unlimited: false });
  return json({});
}) as typeof fetch;
class XHR {
  upload: any = {}; withCredentials = false; status = 0; responseText = ""; url = ""; onload: any; onerror: any; onabort: any;
  open(_m: string, u: string) { this.url = u; } setRequestHeader() {} abort() {}
  send() { if (this.url.endsWith("/previews")) setTimeout(() => { this.status = 200; this.responseText = JSON.stringify({ preview_id: "p1", duration_sec: 40, stage: "uploaded", has_video: true, has_audio: true }); this.onload?.(); }, 100); else { log.jobs++; this.onerror?.(); } }
}
(window as any).XMLHttpRequest = XHR;
// Capture downloads instead of navigating.
HTMLAnchorElement.prototype.click = function () {
  const a = this; if (!a.download) return;
  void (globalThis as any).__origFetch(a.href).then((r: Response) => r.blob()).then(async (b: Blob) => log.saved.push({ name: a.download, type: b.type, text: await b.text() }));
};
function wav() {
  const rate = 8000, n = rate * 40, buf = new ArrayBuffer(44 + n), v = new DataView(buf);
  const s = (o: number, t: string) => [...t].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  s(0, "RIFF"); v.setUint32(4, 36 + n, true); s(8, "WAVE"); s(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate, true); v.setUint16(32, 1, true); v.setUint16(34, 8, true); s(36, "data"); v.setUint32(40, n, true);
  new Uint8Array(buf, 44).fill(128);
  return new File([buf], "voice-note.wav", { type: "audio/wav" });
}
let setF: (f: File | null) => void = () => {};
let setView: (v: string) => void = () => {};
function App() {
  const [file, setFile] = useState<File | null>(null); setF = setFile;
  const [view, sv] = useState("upload"); setView = sv;
  if (view !== "upload") return <Route key={view} path="/watch/:id"><Watch /></Route>;
  return <main style={{ maxWidth: 1200, margin: "0 auto", padding: 24 }}>
    <UploadForm langs={LANGS} file={file} setFile={setFile} onStarted={() => {}} onUploading={() => {}} credits={{ available: 276 }} />
  </main>;
}
try { localStorage.setItem("avt.target-lang", "ta"); } catch { /* ignore */ }
createRoot(document.getElementById("root")!).render(<QueryClientProvider client={new QueryClient()}><App /></QueryClientProvider>);
(window as any).__t = { log, cfg, pick: () => setF(wav()), watch: (k: string) => { history.replaceState(null, "", `/watch/${ID}`); setView(k); } };
document.getElementById("out")!.textContent = "READY";
