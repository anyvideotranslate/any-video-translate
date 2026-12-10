// Isolated fixture: real components, controlled identity/network. Not shipped or routed by the app.
import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Route } from "wouter";
import Watch from "../../src/pages/watch";
import UploadForm from "../../src/components/translate/UploadForm";
import type { Lang } from "../../src/lib/jobs";
import "../../src/index.css";

const id = "a".repeat(32);
const langs = [
  { code: "kn", name: "Kannada", nativeName: "ಕನ್ನಡ", region: "Indian", voiceProvider: "sarvam", voiceAvailable: true },
  { code: "hi", name: "Hindi", nativeName: "हिन्दी", region: "Indian", voiceProvider: "sarvam", voiceAvailable: true },
  { code: "sa", name: "Sanskrit", native: "संस्कृतम्", region: "Indian", voiceProvider: null, voiceAvailable: false },
  { code: "ks", name: "Kashmiri", nativeName: "کٲشُر", region: "Indian", voiceProvider: null },
  { code: "doi", name: "Dogri", nativeName: "डोगरी", region: "Indian", voiceProvider: null },
] as Lang[];
let mode = "dub";
const log = { prepares: 0, quotes: 0, jobs: 0, stages: 0, frames: 0, renders: [] as unknown[], downloads: 0 };
let holdUpload = false;
const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
const originalFetch = window.fetch.bind(window);
const json = (body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } }));
window.fetch = async (input, init) => {
  const url = String(input);
  if (url.startsWith("/fixture-")) return originalFetch(url, init);
  if (url === "/api/languages") return json({ languages: langs });
  if (url.includes("/frame")) {
    log.frames++;
    const query = new URL(url, location.origin).searchParams;
    return originalFetch(`/fixture-preview-hi-${query.get("position") || "bottom"}-${query.get("size") || "medium"}.png`);
  }
  if (url.includes("/subtitle-renders") && init?.method === "POST") {
    const s = JSON.parse(String(init.body));
    log.renders.push(s);
    return json({ render_id: `${s.position}-${s.size}`, status: "rendering" });
  }
  if (url.includes("/subtitle-renders") && url.endsWith("/download")) { log.downloads++; return originalFetch("/fixture-media.mp4"); }
  if (url.includes("/subtitle-renders/")) return json({ render_id: "middle-large", status: "ready" });
  if (url.includes("/media-url")) return json({ url: url.includes("kind=captions") ? "/fixture-captions.vtt" : "/fixture-media.mp4", expires_at: Date.now() / 1000 + 3600 });
  if (url === `/api/web/jobs/${id}`) return json({ job: {
    job_id: id, filename: "Kannada interview.mp4", target_lang: "hi", source_lang: "auto", detected_language: "kn",
    stage: "done", duration_sec: 112, created_at: Date.now() / 1000 - 100, expires_at: Date.now() / 1000 + 86000,
    add_subtitles: true, subtitles_only: mode === "subtitles", audio_only: false, correction_used: false,
    transcript: [{ start: 0, end: 2, text: "यह असंभव है, क्योंकि यह एक अनुवाद है।", original: "ಇದು ಅನುವಾದದ ಉದಾಹರಣೆ." }],
    watched: true, subtitle_position: "bottom", subtitle_size: "medium"
  } });
  if (url.includes("/previews/") && /\/(prepare|quote)$/.test(url)) {
    if (url.endsWith("/prepare")) log.prepares++; else log.quotes++;
    const s = JSON.parse(String(init?.body));
    return json({ preview_id: "fixture-preview", preparation_complete: true, detected_language: "kn", source_lang: "kn",
      target_lang: s.target_lang, minutes: s.subtitles_only ? 20 : 40, available: 219, can_translate: true, multiplier: s.subtitles_only ? .5 : 1,
      has_video: true, has_audio: true });
  }
  if (url.includes("/credits")) return json({ available: 219, unlimited: false });
  return json({});
};
class FixtureXHR {
  upload: any = {}; status = 0; responseText = ""; onload: any; onabort: any;
  open() {} setRequestHeader() {} abort() { this.onabort?.(); }
  send() { log.stages++; setTimeout(() => { this.status = 200; this.responseText = JSON.stringify({ preview_id: "fixture-preview", has_video: true, has_audio: true }); this.onload?.(); }, holdUpload ? 60000 : 10); }
}
(window as any).XMLHttpRequest = FixtureXHR;
let change: (s: string) => void;
let pick: (file: File) => void;
function App() {
  const [screen, setScreen] = useState("dub"); change = setScreen;
  const [file, setFile] = useState<File | null>(null); pick = setFile;
  return screen === "upload" ? <main style={{ padding: 24 }}><UploadForm langs={langs} file={file} setFile={setFile} onStarted={() => { log.jobs++; }} onUploading={() => {}} credits={{ available: 219 }} /></main>
    : <Route path="/watch/:id"><Watch key={screen} /></Route>;
}
history.replaceState(null, "", `/watch/${id}`);
localStorage.setItem("avt.target-lang", "ks");
createRoot(document.getElementById("root")!).render(<QueryClientProvider client={qc}><App /></QueryClientProvider>);
(window as any).__results = {
  log,
  holdUpload: () => { holdUpload = true; },
  show: (s: string) => { mode = s; qc.clear(); change(s); },
  pick: async () => { const r = await originalFetch("/fixture-media.mp4"); pick(new File([await r.blob()], "test.mp4", { type: "video/mp4" })); },
};
