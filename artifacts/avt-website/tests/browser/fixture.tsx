// Isolated UploadForm fixture: mocked token, fetch and XHR. No real network, no providers.
import { createRoot, type Root } from "react-dom/client";
import { useState } from "react";
const act = async (fn: () => unknown) => { await fn(); await new Promise((r) => setTimeout(r, 30)); };
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import UploadForm from "@/components/translate/UploadForm";
import ActiveJob from "@/components/translate/ActiveJob";
import Watch from "@/pages/watch";
import { Route, Router } from "wouter";
import { useHashLocation } from "wouter/use-hash-location";
import "@/index.css";

type Req = { method: string; url: string; body: any; fields?: Record<string, string>; t: number; xhr?: FakeXHR };
let reqs: Req[] = [];
let fetchHandler: (r: Req) => Promise<Response> | Response = () => new Response("{}");
const xhrs: FakeXHR[] = [];
class FakeXHR {
  method = ""; url = ""; status = 0; responseText = ""; aborted = false; fields: Record<string, string> = {};
  upload: any = {}; onload: any; onerror: any; onabort: any; withCredentials = false;
  open(m: string, u: string) { this.method = m; this.url = u; }
  setRequestHeader() {}
  send(fd: FormData) { fd.forEach((v, k) => { this.fields[k] = typeof v === "string" ? v : `<file ${(v as File).name}>`; }); xhrs.push(this); reqs.push({ method: this.method, url: this.url, body: null, fields: this.fields, t: performance.now(), xhr: this }); this.upload.onprogress?.({ lengthComputable: true, loaded: 1, total: 2 }); }
  abort() { if (this.aborted || this.status) return; this.aborted = true; this.onabort?.(); }
  respond(status: number, body: unknown) { if (this.aborted) return; this.status = status; this.responseText = JSON.stringify(body); this.onload?.(); }
}
(window as any).XMLHttpRequest = FakeXHR;
window.fetch = (async (input: RequestInfo, init: RequestInit = {}) => {
  const r: Req = { method: init.method ?? "GET", url: String(input), body: init.body ? JSON.parse(String(init.body)) : null, t: performance.now() };
  reqs.push(r);
  return fetchHandler(r);
}) as typeof fetch;
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });

function wav(seconds: number, name = "clip.wav") {
  const rate = 8000, n = rate * seconds, buf = new ArrayBuffer(44 + n), v = new DataView(buf);
  const s = (o: number, t: string) => [...t].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  s(0, "RIFF"); v.setUint32(4, 36 + n, true); s(8, "WAVE"); s(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate, true); v.setUint16(32, 1, true); v.setUint16(34, 8, true); s(36, "data"); v.setUint32(40, n, true);
  return new File([buf], name, { type: "audio/wav" });
}
const langs = [{ code: "fr", name: "French", native: "Français", region: "Europe", voiceAvailable: true }];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(fn: () => boolean, what: string, ms = 5000) { const t = performance.now(); while (!fn()) { if (performance.now() - t > ms) throw new Error("timeout: " + what); await sleep(10); } }
const btn = () => document.querySelector<HTMLButtonElement>("button[type=submit]")!;
const click = async (el: HTMLElement) => { await act(async () => { el.click(); }); await sleep(20); };
const stages = () => xhrs.filter((x) => x.url === "/api/translation/previews");
const of = (p: string) => reqs.filter((r) => r.url.includes(p));

let root: Root | null = null; let started: string[] = [];
let pick: (f: File | null) => void = () => {};
function Host() { const [file, setFile] = useState<File | null>(null); pick = setFile; return <UploadForm langs={langs} file={file} setFile={setFile} onStarted={(j) => started.push(j)} onUploading={() => {}} credits={{ available: 30 }} />; }
async function mount(handler: typeof fetchHandler) {
  if (root) { const r = root; await act(async () => r.unmount()); }
  reqs = []; xhrs.length = 0; started = []; fetchHandler = handler;
  const el = document.createElement("div"); document.getElementById("root")!.replaceChildren(el);
  root = createRoot(el);
  await act(async () => root!.render(<QueryClientProvider client={new QueryClient()}><Host /></QueryClientProvider>));
}
const api = (prepare: unknown) => (r: Req) => {
  if (r.url === "/api/pricing") return json({ currency: "USD", packs: [] });
  if (r.url === "/api/web/quote") return json({ minutes: 2, multiplier: 1, available: 30, can_translate: true });
  if (r.url.endsWith("/prepare")) return json(prepare);
  if (r.url === "/api/translation/upload-intents") return json({ upload_id: "U1" });
  if (r.method === "DELETE") return json({ cancelled: true });
  return json({});
};
const results: Record<string, string> = {};
async function scenario(name: string, fn: () => Promise<void>) { try { await fn(); results[name] = "ok"; } catch (e) { results[name] = "FAIL " + (e as Error).message; } }
const ok = (c: unknown, m: string) => { if (!c) throw new Error(m); };

// Review-only entry points use the real components and fully mocked requests.
(window as any).__review = {
  async select() {
    langs.splice(0, langs.length, { code: "ta", name: "Tamil", native: "தமிழ்", region: "India", voiceAvailable: true });
    await mount(api({ minutes: 1, multiplier: 1, available: 30, can_translate: true }));
    fetchHandler = (r) => r.url === "/api/web/quote"
      ? json({ minutes: 1, multiplier: 1, available: 30, can_translate: true })
      : api({ minutes: 1, multiplier: 1, available: 30, can_translate: true })(r);
    const dt = new DataTransfer();
    dt.items.add(wav(50, "interview.wav")); dt.items.add(wav(3, "second.wav"));
    const input = document.querySelector<HTMLInputElement>("input[type=file]")!;
    input.files = dt.files; input.dispatchEvent(new Event("change", { bubbles: true }));
    await until(() => !btn().disabled, "review file");
    await act(() => stages()[0].respond(200, { preview_id: "REVIEW", stage: "uploaded" }));
    ok(document.querySelector("[data-testid=multi-file-note]")?.textContent === "One video at a time for now. We used the first one.", "exact intake notice");
  },
  async cost() {
    await click(btn()); await until(() => btn().textContent === "Translate", "review cost");
    ok(/^This video costs 0:01 · You have 0:30$/.test(document.querySelector("[data-testid=instant-quote]")?.textContent ?? ""), "exact prepared box: " + document.querySelector("[data-testid=instant-quote]")?.textContent);
  },
  async finished() {
    root?.unmount();
    const job = { job_id: "REVIEW", stage: "done", filename: "interview.mp4", target_lang: "ta", source_lang: "en", detected_language: "en", duration_sec: 50,
      output_duration_sec: 61.806, created_at: Date.now() / 1000, expires_at: Date.now() / 1000 + 86400,
      transcript: [{ start: 0, end: 3, speaker: "0", original: "Well, we were walking around.", translated: "நாங்கள் சுற்றி நடந்து கொண்டிருந்தோம்." }] };
    fetchHandler = (r) => r.url === "/api/languages" ? json({ languages: langs })
      : r.url === "/api/web/jobs/REVIEW" ? json({ job })
      : r.url === "/api/translation/jobs/REVIEW" ? json(job)
      : json({});
    document.getElementById("root")!.replaceChildren();
    location.hash = "/translate";
    root = createRoot(document.getElementById("root")!);
    await act(() => root!.render(<QueryClientProvider client={new QueryClient()}><Router hook={useHashLocation}>
      <Route path="/translate"><ActiveJob id="REVIEW" onClear={() => {}} /></Route>
      <Route path="/watch/:id"><Watch /></Route>
    </Router></QueryClientProvider>));
    await until(() => location.hash === "#/watch/REVIEW" && !!document.querySelector('[aria-label="Transcript"]'), "automatic player")
      .catch(e => { throw new Error(`${e.message}; hash=${location.hash}; body=${document.body.textContent?.slice(0, 1800)}`); });
    for (const label of ["Download", "Share", "Translate another"]) ok(document.body.textContent!.includes(label), label);
    ok(!/Ready to watch|Watch it now/.test(document.body.textContent!), "no interstitial");
  }
};

(async () => {
  await scenario("upload starts on selection; Check cost waits for upload, prepares/detects, Translate starts that exact quote", async () => {
    await mount(api({ minutes: 2, multiplier: 1, available: 30, can_translate: true, preview_id: "P1" }));
    await act(async () => pick(wav(3)));
    await until(() => stages().length === 1, "stage xhr");
    // Tiny local media can finish metadata before this asynchronous assertion.
    // The stable contract is that staging needs neither a quote nor preparation.
    ok(of("/api/web/quote").length === 0 && of("/prepare").length === 0, "upload starts independently of cost and preparation");
    ok(stages()[0].fields.stage_only === "true" && /^[0-9a-f]{32}$/.test(stages()[0].fields.preparation_id) && stages()[0].fields.source_lang === "auto", "stage fields " + JSON.stringify(stages()[0].fields));
    ok(/no charge until you press Translate/.test(document.body.textContent!), "background notice");
    await until(() => /ready to translate/.test(document.body.textContent!) && !btn().disabled, "duration");
    ok(btn().textContent === "Check cost", "label " + btn().textContent);
    await click(btn());
    ok(btn().textContent === "Checking language and cost..." && btn().disabled, "waiting for upload: " + btn().textContent);
    await click(btn()); await click(btn());
    ok(of("/prepare").length === 0, "no prepare before upload finishes");
    ok(stages().length === 1, "no duplicate staging");
    await act(async () => stages()[0].respond(200, { preview_id: "P1", duration_sec: 3, stage: "uploaded" }));
    await until(() => btn().textContent === "Translate", "exact quote after prepare");
    ok(of("/prepare").length === 1 && of("/api/web/quote").length === 0, "Check cost prepared the staged file");
    ok(!xhrs.some((x) => x.url === "/api/translation/jobs") && of("upload-intents").length === 0, "no job or charge from Check cost");
    await click(btn());
    await until(() => xhrs.some((x) => x.url === "/api/translation/jobs"), "job xhr");
    const job = xhrs.find((x) => x.url === "/api/translation/jobs")!;
    ok(of("/prepare").length === 1 && of("/prepare")[0].url.includes("/P1/"), "one prepare on staged id");
    ok(JSON.stringify(of("/prepare")[0].body) === JSON.stringify({ target_lang: "fr", source_lang: "auto", add_subtitles: false, audio_mode: "mute" }), "prepare body");
    ok(job.fields.preview_id === "P1" && job.fields.confirmed_minutes === "2" && job.fields.confirmed_multiplier === "1" && !!job.fields.client_timing, "job fields");
    await act(async () => job.respond(200, { job_id: "J1" }));
    await until(() => started[0] === "J1", "onStarted");
    ok(xhrs.filter((x) => x.url === "/api/translation/jobs").length === 1, "one job");
  });
  await scenario("detected source shown after Check cost; manual source requotes before Translate; job uses new quote", async () => {
    const base = api({ minutes: 2, multiplier: 1, available: 30, can_translate: true, detected_language: "en" });
    await mount((r) => r.url.endsWith("/quote") && r.url.includes("/previews/") ? new Promise<Response>((res) => setTimeout(() => res(json({ minutes: 3, multiplier: 1.5, available: 30, can_translate: true })), 300)) : base(r));
    langs.splice(0, langs.length, { code: "fr", name: "French", native: "Français", region: "Europe", voiceAvailable: true }, { code: "en", name: "English", native: "English", region: "Europe", voiceAvailable: true });
    await act(async () => pick(wav(3)));
    await until(() => stages().length === 1 && !btn().disabled, "ready");
    await act(async () => stages()[0].respond(200, { preview_id: "P2", stage: "uploaded" }));
    await click(btn()); await until(() => btn().textContent === "Translate", "quote");
    ok(!document.querySelector("[data-testid=pair-from]") && !document.querySelector("[data-testid=pair-to]"), "no From/To by default");
    ok(document.querySelector("[data-testid=detected-language]")!.textContent === "Detected - English", "detected text");
    await click(document.querySelector<HTMLButtonElement>("[data-testid=change-language]")!);
    const from = document.querySelector<HTMLSelectElement>("[data-testid=pair-from]")!;
    ok(from.selectedOptions[0].text === "English (detected)", "detected label: " + from.selectedOptions[0].text);
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(from, "fr"); from.dispatchEvent(new Event("change", { bubbles: true })); });
    ok(of("/P2/quote").length === 1 && of("/P2/quote")[0].body.source_lang === "fr", "requote sent immediately");
    ok(btn().disabled && btn().textContent === "Updating cost..." && !document.querySelector("[data-testid=instant-quote]"), "old quote hidden, Translate disabled");
    await click(btn());
    ok(!xhrs.some((x) => x.url === "/api/translation/jobs"), "no job while requoting");
    await until(() => btn().textContent === "Translate" && !btn().disabled, "requoted");
    ok(/uses 1\.5× minutes · This video costs 0:03/.test(document.querySelector("[data-testid=instant-quote]")!.textContent!), "rate prefix: " + document.querySelector("[data-testid=instant-quote]")!.textContent);
    ok(of("/prepare").length === 1, "prepared transcript reused");
    await click(btn());
    await until(() => xhrs.some((x) => x.url === "/api/translation/jobs"), "job after Translate");
    const f = xhrs.find((x) => x.url === "/api/translation/jobs")!.fields;
    ok(f.confirmed_minutes === "3" && f.confirmed_multiplier === "1.5" && f.source_lang === "fr", "job uses new quote " + JSON.stringify(f));
    langs.splice(0, langs.length, { code: "fr", name: "French", native: "Français", region: "Europe", voiceAvailable: true });
  });
  await scenario("replacement aborts stale upload and ignores late response; removal deletes staged copy", async () => {
    await mount(api({ minutes: 2, multiplier: 1, can_translate: true }));
    await act(async () => pick(wav(3, "a.wav")));
    await until(() => stages().length === 1, "a");
    const a = stages()[0];
    await act(async () => pick(wav(4, "b.wav")));
    await until(() => stages().length === 2, "b");
    ok(a.aborted, "stale upload aborted");
    await act(async () => stages()[1].respond(200, { preview_id: "PB", stage: "uploaded" }));
    await sleep(50);
    await act(async () => pick(null));
    await until(() => reqs.some((r) => r.method === "DELETE" && r.url.endsWith("/PB")), "delete staged on remove");
    ok(of("/prepare").length === 0 && !xhrs.some((x) => x.url === "/api/translation/jobs"), "nothing prepared");
  });
  await scenario("invalid files never upload; unreadable file aborts its upload", async () => {
    await mount(api({}));
    await act(async () => pick(new File([], "empty.mp4", { type: "video/mp4" })));
    await act(async () => pick(new File(["x"], "notes.txt", { type: "text/plain" })));
    await sleep(100);
    ok(stages().length === 0, "no upload for invalid files");
    await act(async () => pick(new File([new Uint8Array(2048)], "broken.mp4", { type: "video/mp4" })));
    await until(() => stages().length === 1, "upload started for plausible file");
    await until(() => !!document.querySelector("[role=alert]"), "unreadable error");
    ok(stages()[0].aborted, "upload aborted after duration read failed");
  });
  await scenario("lost jobs response fails closed with Library link and no resubmit", async () => {
    await mount(api({ minutes: 2, multiplier: 1, available: 30, can_translate: true }));
    await act(async () => pick(wav(3)));
    await until(() => stages().length === 1 && !btn().disabled, "ready");
    await act(async () => stages()[0].respond(200, { preview_id: "PX", stage: "uploaded" }));
    await click(btn()); await until(() => btn()?.textContent === "Translate", "quote");
    await click(btn());
    await until(() => xhrs.some((x) => x.url === "/api/translation/jobs"), "job xhr");
    await act(async () => xhrs.find((x) => x.url === "/api/translation/jobs")!.onerror());
    await until(() => !!document.querySelector("[data-testid=uncertain-library]"), "library link");
    ok(!btn(), "no submit button while uncertain");
    ok(/check your Library/i.test(document.body.textContent!), "message");
    await sleep(100);
    ok(stages().length === 1 && xhrs.filter((x) => x.url === "/api/translation/jobs").length === 1 && of("/prepare").length === 1, "no restage/resubmit");
    ok(!reqs.some((r) => r.method === "DELETE"), "staged copy kept");
  });
  await scenario("two steps: one action button, compact cost, remove resets step 1", async () => {
    await mount(api({ minutes: 2, multiplier: 1, available: 30, can_translate: true }));
    await act(async () => pick(wav(3)));
    await until(() => !btn().disabled, "ready");
    ok(document.querySelectorAll("button[type=submit]").length === 1 && btn().textContent === "Check cost", "only Check cost");
    ok(!document.querySelector("[data-testid=change-step1]"), "no change link before cost");
    await act(async () => stages()[0].respond(200, { preview_id: "PS", stage: "uploaded" }));
    await click(btn()); await until(() => btn().textContent === "Translate", "translate");
    ok(document.querySelectorAll("button[type=submit]").length === 1, "single action button");
    const box = document.querySelector("[data-testid=instant-quote]")!.textContent!;
    ok(/^This video costs 0:02 \(5-second minimum\) · You have 0:30$/.test(box), "compact cost: " + box);
    ok(!/credit value|Rounded|Spoken language:/.test(box), "no extras in box");
    ok(!/server confirms/i.test(document.body.textContent!) && !/we ask you again/i.test(document.body.textContent!), "no server explanation");
    ok(!document.querySelector("[data-testid=repriced]"), "no rate message without change");
    ok(!document.querySelector("[data-testid=change-step1]") && !/Change video or language/.test(document.body.textContent!), "no change-video link after cost");
    await click(document.querySelector<HTMLButtonElement>("button[aria-label='Remove file']")!);
    await until(() => !/ready to translate/.test(document.body.textContent!), "file cleared");
    ok(!document.querySelector("[data-testid=instant-quote]") && btn().textContent === "Check cost", "back to step 1");
    ok(reqs.some((r) => r.method === "DELETE") || stages()[0].aborted, "staged upload dropped");
  });
  await scenario("multiple dropped files: first used, exact notice", async () => {
    await mount(api({}));
    const dt = new DataTransfer(); dt.items.add(wav(3, "first.wav")); dt.items.add(wav(3, "second.wav"));
    const zone = document.querySelector(".avt-drop")!;
    await act(async () => { zone.dispatchEvent(Object.assign(new Event("drop", { bubbles: true, cancelable: true }), { dataTransfer: dt })); });
    await until(() => stages().length === 1, "stage");
    ok(document.querySelector("[data-testid=multi-file-note]")?.textContent === "One video at a time for now. We used the first one.", "exact note");
    ok(stages()[0].fields.file === "<file first.wav>" && /first\.wav/.test(document.body.textContent!) && !/second\.wav/.test(document.body.textContent!), "first only");
  });
  await scenario("cancel during background upload allows retry", async () => {
    await mount(api({}));
    await act(async () => pick(wav(3)));
    await until(() => stages().length === 1, "stage");
    const cancel = [...document.querySelectorAll("button")].find((b) => b.textContent === "Cancel")!;
    await click(cancel);
    ok(stages()[0].aborted, "aborted");
    const again = await (async () => { await until(() => [...document.querySelectorAll("button")].some((b) => b.textContent === "Upload again"), "retry btn"); return [...document.querySelectorAll("button")].find((b) => b.textContent === "Upload again")!; })();
    await click(again);
    ok(stages().length === 2, "re-staged");
  });
  document.getElementById("out")!.textContent = "RESULTS " + JSON.stringify(results);
})();
