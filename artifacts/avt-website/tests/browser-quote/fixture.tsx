// Isolated web fixture: real SiteHeader + UploadForm, all /api calls mocked in-page. No auth, no uploads, no charges.
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Route, useLocation } from "wouter";
import SiteHeader from "@/components/home/SiteHeader";
import UploadForm from "@/components/translate/UploadForm";
import SubtitleDownloadMenu from "@/components/translate/SubtitleDownloadMenu";
import Watch from "@/pages/watch";
import type { Lang } from "@/lib/jobs";
import "@/index.css";

const LANGS: Lang[] = [
  { code: "en", name: "English", native: "English", region: "Europe", voiceAvailable: true },
  { code: "ta", name: "Tamil", native: "தமிழ்", region: "Asia", voiceAvailable: true },
  { code: "yo", name: "Yoruba", native: "Yorùbá", region: "Africa", voiceAvailable: true, voiceProvider: "spitch" },
];
const RATE: Record<string, number> = { auto: 1, en: 1, ta: 1, yo: 4 };
const log = { quotes: [] as any[], prepares: [] as any[], stages: 0, jobs: 0, other: [] as string[] };
let serverBalance=276;
let serverTracks={has_video:true,has_audio:true};
const exact = (b: any) => {
  const m = b.subtitles_only ? 0.5 : b.target_lang === "yo" ? 4 : b.source_lang === "yo" ? 2 : 1;
  return { minutes: Math.max(5,Math.ceil(40*(m+(!b.subtitles_only&&b.add_subtitles?0.25:0)))), multiplier:m,
    duration_sec:40,available:serverBalance,unlimited:false,can_translate:true,detected_language:"en",
    source_lang:b.source_lang==="auto"?"en":b.source_lang,target_lang:b.target_lang,
    subtitles_only:!!b.subtitles_only,add_subtitles:!!(b.subtitles_only||b.add_subtitles), ...serverTracks };
};
const json = (b: unknown, delay = 0) => new Promise<Response>((r) => setTimeout(() => r(new Response(JSON.stringify(b), { status: 200, headers: { "Content-Type": "application/json" } })), delay));
window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url === "/api/languages") return json({ languages: LANGS });
  if (url.includes("/api/web/jobs/")) {
    if (url.includes("/media-url")) return json({ url: URL.createObjectURL(wav(40)), expires_at: Date.now()/1000+3600 });
    return json({ job: {
      id: "a".repeat(32), job_id: "a".repeat(32), stage: "done", watched: true,
      filename: "scroll-fixture.mp4", original_filename: "scroll-fixture.mp4",
      target_lang: "ta", source_lang: "en", duration_sec: 40, expires_at: Date.now()/1000+3600,
      add_subtitles: false, subtitles_only: false, audio_only: false,
      transcript: Array.from({length:80}, (_,i)=>({start:i*.4,end:i*.4+.4,text:`Fixture sentence ${i}.`,original:`Source sentence ${i}.`})),
    } });
  }
  if (url.includes("/api/web/quote")) {
    const b = JSON.parse(String(init?.body));
    log.quotes.push(b);
    const m = RATE[b.source_lang] ?? 1;
    const minutes = Math.round(b.duration_sec) * m;
    return json({ minutes, multiplier: m, available: 276, unlimited: false, can_translate: true }, 700);
  }
  if (url.includes("/prepare")) { const b = JSON.parse(String(init?.body)); log.prepares.push(b); return json(exact(b), 500); }
  if (/\/previews\/[^/]+\/quote/.test(url)) { const b = JSON.parse(String(init?.body)); log.quotes.push(b); return json(exact(b), 700); }
  if (url.includes("upload-intents")) { log.jobs++; return json({ upload_id: "never" }); }
  log.other.push(url);
  if (url.includes("/api/credits")) return json({ available: serverBalance, unlimited: false });
  if (url.includes("billing")) return json({ paused: false });
  return json({});
}) as typeof fetch;
// Fake XHR: staging returns a preview id in-page (no file leaves the page); job creation is counted and never succeeds.
class StuckXHR {
  upload: any = {}; withCredentials = false; status = 0; responseText = ""; url = ""; onload: any; onerror: any; onabort: any;
  open(_m: string, u: string) { this.url = u; } setRequestHeader() {} abort() {}
  send() {
    if (this.url.endsWith("/previews")) { log.stages++; setTimeout(() => { this.upload.onprogress?.({ lengthComputable: true, loaded: 1, total: 1 }); this.status = 200; this.responseText = JSON.stringify({ preview_id: "fixture-preview", duration_sec: 40, stage: "uploaded", ...serverTracks }); this.onload?.(); }, 200); }
    else { log.jobs++; this.onerror?.(); }
  }
}
(window as any).XMLHttpRequest = StuckXHR;

function wav(seconds: number) {
  const rate = 8000, n = rate * seconds, buf = new ArrayBuffer(44 + n), v = new DataView(buf);
  const s = (o: number, t: string) => [...t].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  s(0, "RIFF"); v.setUint32(4, 36 + n, true); s(8, "WAVE"); s(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate, true); v.setUint16(32, 1, true); v.setUint16(34, 8, true); s(36, "data"); v.setUint32(40, n, true);
  new Uint8Array(buf, 44).fill(128);
  return new File([buf], "voice-note.wav", { type: "audio/wav" });
}

let setF: (f: File | null) => void = () => {};
let setMenuSubs: (value: boolean) => void = () => {};
const menuFormats: string[] = [];
let showWatch: () => void = () => {};
function App() {
  const [,navigate]=useLocation();
  (window as any).__navigate=navigate;
  const [file, setFile] = useState<File | null>(null);
  const [watchView, setWatchView] = useState(false);
  showWatch = () => { setWatchView(true); navigate(`/watch/${"a".repeat(32)}`); };
  const [menuSubs, changeMenuSubs] = useState(true);
  setMenuSubs = changeMenuSubs;
  setF = setFile;
  if (watchView) return <Route path="/watch/:id"><Watch /></Route>;
  return <>
    <SiteHeader />
    <main style={{ maxWidth: 1200, margin: "0 auto", padding: "24px clamp(16px,5vw,64px)" }}>
      <UploadForm langs={LANGS} file={file} setFile={setFile} onStarted={() => {}} onUploading={() => {}} credits={{ available: 276 }} />
      <div id="subtitle-menu-fixture">
        <SubtitleDownloadMenu options={[
          ...(menuSubs ? [{ key: "subtitles", label: "SRT (.srt)", hint: "For video editors" }] : []),
          { key: "text", label: "TXT (.txt)", hint: "Plain transcript" },
        ]} busyKey={null} disabled={false} onPick={key => menuFormats.push(key)} />
      </div>
    </main>
  </>;
}
try { localStorage.setItem("avt.target-lang", "ta"); } catch { /* ignore */ }
createRoot(document.getElementById("root")!).render(<QueryClientProvider client={new QueryClient()}><App /></QueryClientProvider>);
(window as any).__q = { log, menuFormats, showWatch: () => showWatch(), setMenuSubs: (value:boolean) => setMenuSubs(value), pick: () => { serverTracks={has_video:true,has_audio:true};setF(wav(40)); },
  pickFile:(name:string,b64:string,tracks:typeof serverTracks) => {
    serverTracks=tracks;
    setF(new File([Uint8Array.from(atob(b64),c=>c.charCodeAt(0))],name,
      {type: name.endsWith(".mp3")?"audio/mpeg":name.endsWith(".opus")?"audio/ogg":"video/mp4"}));
  }, setBalance:(n:number)=>{serverBalance=n;} };
document.getElementById("out")!.textContent = "READY";
