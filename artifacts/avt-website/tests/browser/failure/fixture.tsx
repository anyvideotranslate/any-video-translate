// Isolated ActiveJob failure fixture. Clerk is replaced by the fixture stub at build time only; network is mocked.
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import ActiveJob from "@/components/translate/ActiveJob";
import JobCard from "@/components/translate/JobCard";
import TranslationFailure from "@/components/translate/TranslationFailure";
import { useQuery } from "@tanstack/react-query";
import { notifyBalanceChanged, useBalanceRefresh } from "@/lib/credits";
import "@/index.css";

type Req = { method: string; url: string; auth: string | null; billing: string | null };
let reqs: Req[] = [];
let handler: (r: Req) => Promise<Response> | Response = () => new Response("{}");
window.fetch = (async (input: RequestInfo, init: RequestInit = {}) => {
  const h = new Headers(init.headers);
  const r = { method: init.method ?? "GET", url: String(input), auth: h.get("Authorization"), billing: h.get("X-Billing-Unit-Version") };
  reqs.push(r); return handler(r);
}) as typeof fetch;
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(fn: () => boolean, what: string, ms = 5000) { const t = performance.now(); while (!fn()) { if (performance.now() - t > ms) throw new Error("timeout: " + what); await sleep(10); } }
const RAW = "Sarvam TTS HTTP 429: {\"error\":\"rate_limit_exceeded\"} at synth.py:88";
const base = { filename: "family-dinner.mp4", target_lang: "fr", source_lang: "en", detected_language: "en", duration_sec: 62, minutes: 2, progress: 0.4, created_at: Date.now() - 60000, expires_at: null, transcript: [], correction_used: false, watched: false };
const failed = (id: string, extra: object) => ({ ...base, job_id: id, stage: "failed", error: RAW, ...extra });
const running = (id: string) => ({ ...base, job_id: id, stage: "translating", error: null });

let root: Root | null = null; let current = ""; let cleared = 0;
function Host({ first }: { first: string }) {
  const [id, setId] = useState<string | null>(first);
  return id ? <ActiveJob key={id} id={id} onClear={() => { cleared++; setId(null); }} onRetried={(n) => { current = n; setId(n); }} /> : <p data-testid="cleared">cleared</p>;
}
async function mount(first: string, h: typeof handler) {
  if (root) root.unmount();
  document.getElementById("root")!.innerHTML = ""; current = first; reqs = []; cleared = 0; handler = h;
  root = createRoot(document.getElementById("root")!);
  root.render(<QueryClientProvider client={new QueryClient()}><Host first={first} /></QueryClientProvider>);
  await until(() => !!document.querySelector("[data-testid=translation-failure]") || !!document.querySelector(".avt-alert"), "render");
}
const text = () => document.getElementById("root")!.textContent ?? "";
const button = (label: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === label);
const results: Record<string, string> = {};
const ok = (c: unknown, m: string) => { if (!c) throw new Error(m); };
async function scenario(name: string, fn: () => Promise<void>) { try { await fn(); results[name] = "ok"; } catch (e) { results[name] = String((e as Error).message); } }
const SCREENS = {
  released: () => mount("a1b2c3d4-e5f6", (r) => json(failed("a1b2c3d4-e5f6", { billing_released: true, support_reference: "AVT-7Q2K9M" }))),
  checking: () => mount("9f8e7d6c5b4a", () => json(failed("9f8e7d6c5b4a", {}))),
  retryError: async () => {
    await mount("9f8e7d6c5b4a", (r) => r.method === "POST" ? Promise.reject(new TypeError("Failed to fetch")) : json(failed("9f8e7d6c5b4a", { billing_released: true })));
    button("Try again")!.click(); await until(() => /confirm whether/.test(text()), "retry note");
  },
};
const H = 3600, NOW = Date.now() / 1000;
const LANGS = [{ code: "yo", name: "Yorùbá", native: "Yorùbá", region: "Africa", voiceAvailable: true }, { code: "fr", name: "French", native: "Français", region: "Europe", voiceAvailable: true }, { code: "en", name: "English", native: "English", region: "Europe", voiceAvailable: true }];
const card = (o: object) => ({ ...base, job_id: "card0000", target_lang: "fr", stage: "done", error: null, created_at: NOW - H, expires_at: NOW + 23.4 * H, watched: false, ...o });
const LIBRARY = [
  card({ job_id: "yor00001", filename: "grandma-story.mp4", target_lang: "yo", minutes: 24, duration_sec: 6, confirmed_multiplier: 4 }),
  card({ job_id: "fre00002", filename: "lecture-week3.mp4", minutes: 95, duration_sec: 95, confirmed_multiplier: 1, expires_at: NOW + 42 * 60 }),
  card({ job_id: "prt00007", filename: "stopped-early.mp4", target_lang: "yo", minutes: 24, duration_sec: 6, confirmed_multiplier: 4, partial: true, completed_duration_sec: 3, consumed_minutes: 12, released_minutes: 12 }),
  card({ job_id: "f41ed003", minutes: 24, confirmed_multiplier: 4, target_lang: "yo", filename: "wedding-toast.mov", stage: "failed", error: RAW, billing_released: true, billing_checked: true, consumed_minutes: 0, support_reference: "AVT-F41ED003" }),
  card({ job_id: "ref00004", filename: "voice-note.m4a", stage: "failed", error: RAW, billing_refunded: true, consumed_minutes: 0, billing_checked: true }),
  card({ job_id: "par00005", filename: "interview-long.mp4", stage: "failed", error: RAW, billing_refunded: true, consumed_minutes: 40, billing_checked: true }),
  card({ job_id: "old00006", filename: "old-clip.mp4", stage: "failed", error: RAW, expires_at: NOW - 5 * H, media_available: false, billing_checked: false }),
];
function Library() { return <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>{LIBRARY.map((j) => <JobCard key={j.job_id} job={j as never} langs={LANGS} />)}</div>; }
let creditsReads: Record<string, number> = {};
function BalanceHost({ uid }: { uid: string }) {
  useQuery({ queryKey: ["credits", uid], queryFn: async () => { creditsReads[uid] = (creditsReads[uid] ?? 0) + 1; return { available: 24 }; }, staleTime: 30_000 });
  useBalanceRefresh(uid);
  return null;
}
Object.assign(SCREENS, {
  library: async () => { if (root) root.unmount(); root = createRoot(document.getElementById("root")!); root.render(<Library />); await until(() => !!document.querySelector("[data-testid=charge-line]"), "library"); },
  mediaGone: async () => { if (root) root.unmount(); root = createRoot(document.getElementById("root")!);
    root.render(<QueryClientProvider client={new QueryClient()}><div className="avt-card"><TranslationFailure job={{ job_id: "old00006", media_available: false, billing_refunded: true, consumed_minutes: 40 }} onRetried={() => {}} onStartNew={() => {}} /></div></QueryClientProvider>);
    await until(() => !!document.querySelector("[data-testid=retry-hint]"), "gone"); },
});
(window as any).__review = SCREENS;
(async () => {
  await scenario("released: exact no-charge copy, reference, no raw error", async () => {
    await SCREENS.released();
    ok(text().includes("We couldn't finish this translation") && text().includes("We couldn't finish this translation. You weren't charged."), "exact copy");
    ok(text().includes("AVT-7Q2K9M"), "server reference");
    ok(!/Sarvam|429|rate_limit|synth\.py/.test(text()), "no raw text");
    ok(button("Try again") && button("Start a new one"), "both buttons");
    ok(window.dispatchEvent(new Event("beforeunload", { cancelable: true })), "failed job must not warn on leaving");
  });
  await scenario("not released: no no-charge promise, fallback reference", async () => {
    await SCREENS.checking();
    ok(!/weren[’']t charged/.test(text()) && /checking your balance/.test(text()), "balance being checked");
    ok(text().includes("AVT-9F8E7D6C"), "fallback ref");
  });
  await scenario("try again posts once with auth, disables, then polls new job", async () => {
    let release: () => void = () => {};
    await mount("old11111", (r) => {
      if (r.method === "POST") return new Promise<Response>((res) => { release = () => res(json(running("new22222"))); });
      if (r.url.endsWith("/new22222")) return json(running("new22222"));
      return json(failed("old11111", { billing_released: true }));
    });
    button("Try again")!.click(); button("Try again")?.click();
    await until(() => button("Starting again…")?.disabled === true, "disabled");
    const posts = reqs.filter((r) => r.method === "POST");
    ok(posts.length === 1 && posts[0].url === "/api/translation/jobs/old11111/retry", "single POST to retry");
    ok(posts[0].auth === "Bearer fixture-token" && posts[0].billing === "2", "signed-in helper headers");
    release();
    await until(() => current === "new22222" && reqs.some((r) => r.method === "GET" && r.url === "/api/translation/jobs/new22222"), "polls new job");
    await until(() => !window.dispatchEvent(new Event("beforeunload", { cancelable: true })), "running translation warns on leaving");
    ok(!reqs.some((r) => /upload|previews/.test(r.url)), "no reupload");
  });
  await scenario("ambiguous network failure: friendly, no auto repeat", async () => {
    await SCREENS.retryError();
    await sleep(3500);
    ok(reqs.filter((r) => r.method === "POST").length === 1, "no repeat POST");
    ok(!/Failed to fetch/.test(text()) && button("Try again")?.disabled === false, "friendly and re-enabled");
  });
  await scenario("server 400 with technical text stays friendly", async () => {
    await mount("c0ffee00", (r) => r.method === "POST" ? json({ error: "ElevenLabs quota exceeded (HTTP 401)" }, 400) : json(failed("c0ffee00", {})));
    button("Try again")!.click(); await until(() => /restart this translation/.test(text()), "friendly 400");
    ok(!/ElevenLabs|quota/.test(text()), "no raw");
  });
  await scenario("billing race: failed/checked=false keeps polling, flips to no-charge, never restarts", async () => {
    let n = 0;
    await mount("race0001", (r) => {
      if (r.method !== "GET") return json({}, 500);
      n++;
      return json(failed("race0001", n < 2 ? { billing_checked: false } : { billing_checked: true, billing_released: true }));
    });
    ok(/checking your balance/.test(text()) && !/weren[’']t charged/.test(text()), "pending copy first");
    await until(() => /You weren[’']t charged/.test(text()), "flips to no-charge", 9000);
    const gets = reqs.filter((r) => r.method === "GET").length;
    await sleep(3600);
    ok(reqs.filter((r) => r.method === "GET").length === gets, "stops polling once checked");
    ok(reqs.every((r) => r.method === "GET" && r.url === "/api/translation/jobs/race0001"), "status reads only, no retry/upload");
  });
  await scenario("legacy failed without billing_checked stays terminal", async () => {
    await mount("legacy01", () => json(failed("legacy01", {})));
    const gets = reqs.length; await sleep(3600);
    ok(reqs.length === gets, "no extra polling");
  });
  await scenario("library cards: m:ss charge with non-1x rate, authoritative failure labels, failed kept after expiry", async () => {
    await (SCREENS as any).library();
    const lines = [...document.querySelectorAll("[data-testid=charge-line]")].map((e) => e.textContent);
    ok(JSON.stringify(lines) === JSON.stringify(["0:24 · Yorùbá 4×", "1:35", "0:12 · Yorùbá 4×", "0:00 · Yorùbá 4×", "0:00", "0:40"]), "charge lines " + JSON.stringify(lines));
    ok(!/\bmin\b/.test(lines.join(" ")), "no raw seconds as min");
    const labels = [...document.querySelectorAll("[data-testid=failure-label]")].map((e) => e.textContent);
    ok(JSON.stringify(labels) === JSON.stringify(["Didn’t finish · not charged", "Didn’t finish · refunded", "Didn’t finish · partly refunded", "Didn’t finish · checking balance"]), "labels " + JSON.stringify(labels));
    ok(!/Removed|Expired/.test(text()), "expired failure never shown as Removed");
    ok(text().includes("Deleted in 23 h") && text().includes("Deleted in 42 min"), "retention labels");
    ok(text().includes("AVT-F41ED003") && text().includes("AVT-OLD00006"), "references");
    ok(!/Sarvam|429/.test(text()), "no raw error");
  });
  await scenario("media gone: Try again disabled, Start new stays, partly refunded copy", async () => {
    await (SCREENS as any).mediaGone();
    ok(button("Try again")?.disabled === true && button("Start a new one")?.disabled === false, "buttons");
    ok(/can’t be tried again/.test(text()) && text().includes("We couldn't finish this translation. Unused minutes in this translation refunded.") && !/weren[’']t charged/.test(text()), "copy");
  });
  await scenario("balance refresh: pageshow (bfcache), focus, visibility, events; owner isolated", async () => {
    if (root) root.unmount(); creditsReads = {};
    const qc = new QueryClient();
    root = createRoot(document.getElementById("root")!);
    root.render(<QueryClientProvider client={qc}><BalanceHost uid="owner-a" /></QueryClientProvider>);
    qc.setQueryData(["credits", "owner-b"], { available: 999 });
    await until(() => creditsReads["owner-a"] === 1, "initial read");
    const step = async (fire: () => void, want: number, what: string) => { fire(); await until(() => creditsReads["owner-a"] === want, what); };
    await step(() => window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true })), 2, "bfcache pageshow");
    await step(() => window.dispatchEvent(new Event("focus")), 3, "focus");
    await step(() => document.dispatchEvent(new Event("visibilitychange")), 4, "visible");
    await step(() => notifyBalanceChanged(), 5, "balance event");
    ok((qc.getQueryData(["credits", "owner-b"]) as any).available === 999 && !creditsReads["owner-b"], "other owner untouched");
  });
  await scenario("terminal job and late refund confirmation refresh the balance", async () => {
    let n = 0; let balanceEvents = 0;
    const on = () => { balanceEvents++; }; window.addEventListener("avt:balance-changed", on);
    await mount("bal00001", () => { n++; return json(failed("bal00001", n < 2 ? { billing_checked: false } : { billing_checked: true, billing_refunded: true, consumed_minutes: 0 })); });
    await until(() => /Unused minutes in this translation refunded/.test(text()), "refund copy", 9000);
    window.removeEventListener("avt:balance-changed", on);
    ok(balanceEvents >= 2, "balance refreshed on failed and on refund, got " + balanceEvents);
  });
  await scenario("start a new one clears", async () => {
    await SCREENS.checking(); button("Start a new one")!.click();
    await until(() => cleared > 0, "cleared");
  });
  document.getElementById("out")!.textContent = "RESULTS " + JSON.stringify(results);
})();
