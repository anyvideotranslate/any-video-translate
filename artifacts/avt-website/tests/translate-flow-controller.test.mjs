import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { TranslateFlow } from "../src/lib/translate-flow.ts";

const S = { target_lang: "fr", source_lang: "auto", add_subtitles: false, audio_mode: "mute" };
const tick = () => new Promise((r) => setTimeout(r, 0));
test("Translate silently refreshes an increased server quote and starts without another confirmation",async()=>{
  let attempts=0;
  const {f,uploads,prepares}=rig({
    startJob:async()=>{if(++attempts===1)throw Object.assign(new Error("Cost changed"),{status:409});return {job_id:"J1"};},
    requote:async()=>({minutes:3,multiplier:1,detected_language:"fr",can_translate:true}),
  });
  f.select(file()); uploads[0].d.resolve({preview_id:"P1"}); await tick();
  const checking=f.checkCost(S); await tick();
  prepares[0].d.resolve({minutes:2,multiplier:1,detected_language:"en",can_translate:true}); await checking;
  const phases=[]; f.subscribe(()=>phases.push(f.state.phase));
  await f.confirm(S);
  assert.equal(attempts,2);
  assert.deepEqual(phases,["starting","starting","idle"]);
  assert.equal(f.state.exact.minutes,3);
  assert.equal(f.state.jobId,"J1");
});
function defer() { let resolve, reject; const p = new Promise((a, b) => { resolve = a; reject = b; }); return { p, resolve, reject }; }
function rig(over = {}) {
  const log = []; const uploads = []; const prepares = [];
  const deps = {
    newId: () => "a".repeat(32),
    stage: (file, pid, signal, onP) => { const d = defer(); uploads.push({ file, pid, signal, d, onP }); log.push(["stage", file.name, pid]); signal.addEventListener("abort", () => d.reject(Object.assign(new Error("Stopped."), { name: "AbortError" }))); return d.p; },
    prepare: (id, s, signal) => { const d = defer(); prepares.push({ id, s, signal, d }); log.push(["prepare", id]); return d.p; },
    requote: async (id) => { log.push(["requote", id]); return { minutes: 2, multiplier: 1 }; },
    drop: (id) => { log.push(["drop", id]); },
    startJob: async (id, s, q) => { log.push(["job", id, q.minutes, q.multiplier]); return { job_id: "J1" }; },
    ...over,
  };
  return { f: new TranslateFlow(deps), log, uploads, prepares };
}
const file = (n = "a.mp4") => ({ name: n });

test("expired staged upload automatically prepares the held file, without expiry text or a job",async()=>{
  let uploads=0,prepares=0,jobs=0;
  const f=new TranslateFlow({
    stage:async()=>({preview_id:`p${++uploads}`}),
    prepare:async()=>{if(++prepares===1)throw Object.assign(Error("gone"),{status:410});return {minutes:40,multiplier:1};},
    requote:async()=>({minutes:40,multiplier:1}),drop:()=>{},
    startJob:async()=>{jobs++;return {job_id:"never"};},
  });
  f.select(file());await tick();await f.checkCost(S);
  assert.equal(uploads,2);assert.equal(prepares,2);assert.equal(jobs,0);
  assert.equal(f.state.phase,"confirm");assert.equal(f.state.err,null);
});

test("missing preparation at Translate is safely rebuilt and silently uses the current quote",async()=>{
  for(const changed of [false,true]){
    let uploads=0,jobs=0;
    const f=new TranslateFlow({
      stage:async()=>({preview_id:`p${++uploads}`}),
      prepare:async()=>({minutes:changed&&uploads>1?80:40,multiplier:1,detected_language:"en"}),
      requote:async()=>({minutes:40,multiplier:1}),drop:()=>{},
      startJob:async()=>{if(++jobs===1)throw Object.assign(Error("gone"),{status:404});return {job_id:"accepted"};},
    });
    f.select(file());await tick();await f.checkCost(S);await f.confirm(S);
    assert.equal(uploads,2);assert.equal(f.state.err,null);
    assert.equal(jobs,2);assert.equal(f.state.phase,"idle");
  }
});

test("a missing device file offers choosing again instead of an expiry retry loop",async()=>{
  const f=new TranslateFlow({
    stage:async()=>{throw Object.assign(Error("unreadable"),{name:"NotReadableError"});},
    prepare:async()=>({minutes:40}),requote:async()=>({minutes:40}),drop:()=>{},
    startJob:async()=>({job_id:"never"}),
  });
  f.select(file());await tick();await f.checkCost(S);
  assert.equal(f.state.err,"Please choose the file again");
});

test("a missing heartbeat copy never turns Translate into a dead button",async()=>{
  let uploads=0,jobs=0;
  const f=new TranslateFlow({
    stage:async()=>({preview_id:`p${++uploads}`}),
    prepare:async()=>({minutes:40,multiplier:1}),
    requote:async()=>({minutes:40,multiplier:1}),drop:()=>{},
    heartbeat:async()=>{throw Object.assign(Error("gone"),{status:404});},
    startJob:async()=>{jobs++;return {job_id:"accepted"};},
  });
  f.select(file());await tick();await f.checkCost(S);await f.keepAlive();
  assert.equal(f.state.previewId,null);
  await f.confirm(S);
  assert.equal(uploads,2);assert.equal(jobs,1);assert.equal(f.state.phase,"idle");
});

test("selecting a file starts staging only; no prepare or job before Translate", async () => {
  const { f, log, uploads } = rig();
  f.select(file());
  assert.equal(f.state.upload, "uploading");
  uploads[0].onP(40); assert.equal(f.state.pct, 40);
  uploads[0].d.resolve({ preview_id: "P1", duration_sec: 60, stage: "uploaded" }); await tick();
  assert.equal(f.state.upload, "staged");
  assert.deepEqual(log.map((x) => x[0]), ["stage"]);
  assert.match(log[0][2], /^[0-9a-f]{32}$/);
});

test("Translate waits for the running upload, reuses it, and auto-starts when the price is unchanged", async () => {
  const { f, log, uploads, prepares } = rig();
  f.select(file());
  const t = f.translate(S, { minutes: 2, multiplier: 1 });
  await tick();
  assert.equal(prepares.length, 0, "no prepare until upload finishes");
  f.translate(S, { minutes: 2 }); // double click
  uploads[0].d.resolve({ preview_id: "P1" }); await tick();
  assert.equal(uploads.length, 1); assert.equal(prepares.length, 1);
  prepares[0].d.resolve({ minutes: 2, multiplier: 1, can_translate: true }); await t;
  assert.deepEqual(log.filter((x) => x[0] === "job"), [["job", "P1", 2, 1]]);
  assert.equal(f.state.jobId, "J1");
});

test("increased, equal and decreased prices all start quietly with the current quote", async () => {
  for (const exact of [{ minutes: 3, multiplier: 1.5 }, { minutes: 2, multiplier: 1.5 }, { minutes: 1, multiplier: 0.5 }]) {
    const { f, log, uploads, prepares } = rig();
    f.select(file()); uploads[0].d.resolve({ preview_id: "P1" }); await tick();
    const t = f.translate(S, { minutes: 2, multiplier: 1 }); await tick();
    prepares[0].d.resolve({ ...exact, can_translate: true }); await t;
    assert.equal(f.state.jobId, "J1");
    assert.deepEqual(log.filter((x) => x[0] === "job"), [["job", "P1", exact.minutes, exact.multiplier]]);
  }
});

test("a definitive post-Translate price rejection quietly refreshes all price changes", async () => {
  for (const freshMinutes of [55, 109, 218]) {
    let submits=0;
    const f=new TranslateFlow({
      stage:async()=>({preview_id:"P1"}),
      prepare:async()=>({minutes:109,multiplier:1,can_translate:true,detected_language:"en"}),
      requote:async()=>({minutes:freshMinutes,multiplier:2,can_translate:true,detected_language:"yo"}),
      drop:()=>{},
      startJob:async()=>{if(++submits===1)throw Object.assign(Error("cost changed"),{status:409}); return {job_id:"J1"};},
    });
    f.select(file()); await tick(); await f.checkCost(S);
    await f.confirm(S);
    assert.equal(f.state.jobId,"J1");
    assert.equal(submits,2);
  }
});

test("settings change after prepare uses the quote endpoint, not a second prepare", async () => {
  const { f, log, uploads, prepares } = rig();
  f.select(file()); uploads[0].d.resolve({ preview_id: "P1" }); await tick();
  const t = f.checkCost(S); await tick();
  prepares[0].d.resolve({ minutes: 4, multiplier: 2 }); await t;
  f.settingsChanged({ ...S, source_lang: "fr" }); await tick();
  await f.confirm({ ...S, source_lang: "fr" });
  assert.equal(prepares.length, 1);
  assert.ok(log.some((x) => x[0] === "requote"));
  assert.equal(f.state.jobId, "J1");
});

test("replacement aborts stale upload, drops staged media and ignores stale completions", async () => {
  const { f, log, uploads } = rig();
  f.select(file("one.mp4")); uploads[0].d.resolve({ preview_id: "P1" }); await tick();
  f.select(file("two.mp4"));
  assert.ok(log.some((x) => x[0] === "drop" && x[1] === "P1"));
  f.select(file("three.mp4"));
  assert.equal(uploads[1].signal.aborted, true);
  uploads[2].d.resolve({ preview_id: "P3" }); await tick();
  assert.equal(f.state.previewId, "P3");
  f.remove();
  assert.ok(log.some((x) => x[0] === "drop" && x[1] === "P3"));
  assert.equal(f.state.upload, "idle");
});

test("stale response arriving after replacement is dropped and never prepared", async () => {
  const stale = defer();
  let n = 0;
  const { f, log, prepares } = rig({ stage: (file, pid, signal) => { n++; log.push(["stage", file.name]); return n === 1 ? stale.p : Promise.resolve({ preview_id: "P2" }); } });
  f.select(file("one.mp4")); f.translate(S, { minutes: 2 });
  f.select(file("two.mp4"));
  stale.resolve({ preview_id: "STALE" }); await tick();
  assert.ok(log.some((x) => x[0] === "drop" && x[1] === "STALE"));
  assert.equal(prepares.length, 0);
  assert.equal(f.state.previewId, "P2");
});

test("cancel during preparation deletes the staged copy; retry re-uploads; no job", async () => {
  const { f, log, uploads, prepares } = rig();
  f.select(file()); uploads[0].d.resolve({ preview_id: "P1" }); await tick();
  const t = f.translate(S, { minutes: 2, multiplier: 1 }); await tick();
  f.cancel();
  assert.equal(prepares[0].signal.aborted, true);
  assert.ok(log.some((x) => x[0] === "drop" && x[1] === "P1"));
  prepares[0].d.resolve({ minutes: 2, multiplier: 1 }); await t;
  assert.ok(!log.some((x) => x[0] === "job"));
  const t2 = f.translate(S, { minutes: 2, multiplier: 1 }); await tick();
  assert.equal(uploads.length, 2);
  uploads[1].d.resolve({ preview_id: "P2" }); await tick();
  prepares[1].d.resolve({ minutes: 2, multiplier: 1 }); await t2;
  assert.deepEqual(log.filter((x) => x[0] === "job"), [["job", "P2", 2, 1]]);
});

test("stopped background upload and expired stage allow retry", async () => {
  const { f, uploads, prepares } = rig();
  f.select(file()); f.cancel(); await tick();
  assert.equal(f.state.upload, "stopped");
  f.retryUpload(); assert.equal(uploads.length, 2);
  uploads[1].d.resolve({ preview_id: "P2" }); await tick();
  const t = f.translate(S, { minutes: 2 }); await tick();
  prepares[0].d.reject(Object.assign(new Error("gone"), { status: 410 })); await tick();
  assert.equal(uploads.length, 3);
  assert.equal(f.state.phase, "preparing");
  uploads[2].d.resolve({preview_id:"P3"});await tick();
  prepares[1].d.resolve({minutes:2,multiplier:1});await t;
  assert.equal(f.state.jobId,"J1");assert.equal(f.state.err,null);
});

test("UploadForm: Check cost prepares the staged upload; only Translate starts the matching quote", () => {
  const src = readFileSync(new URL("../src/components/translate/UploadForm.tsx", import.meta.url), "utf8");
  assert.match(src, /flow\.checkCost\(settingsRef\.current\)/);
  assert.match(src, /flow\.confirm\(settingsRef\.current\)/);
  assert.doesNotMatch(src, /\/api\/web\/quote/);
  assert.match(src, /stage_only", "true"/);
  assert.match(src, /\/prepare`/);
  assert.match(src, /Nothing is charged until you press Translate/);
});

test("lost /jobs response fails closed: no restage or resubmit on retries", async () => {
  let jobs = 0;
  const { f, log, uploads, prepares } = rig({ startJob: async () => { jobs++; throw new Error("The upload was interrupted."); } });
  f.select(file()); uploads[0].d.resolve({ preview_id: "P1" }); await tick();
  const t = f.translate(S, { minutes: 2, multiplier: 1 }); await tick();
  prepares[0].d.resolve({ minutes: 2, multiplier: 1 }); await t;
  assert.equal(f.state.phase, "uncertain"); assert.match(f.state.err, /Library/);
  await f.translate(S, { minutes: 2, multiplier: 1 }); await f.confirm(S); f.retryUpload(); f.cancel(); f.settingsChanged();
  await f.translate(S, { minutes: 2, multiplier: 1 });
  assert.equal(jobs, 1); assert.equal(uploads.length, 1); assert.equal(prepares.length, 1);
  assert.ok(!log.some((x) => x[0] === "drop"));
  assert.equal(f.state.phase, "uncertain");
});

test("explicit HTTP rejection of /jobs may retry", async () => {
  let jobs = 0;
  const { f, uploads, prepares } = rig({ startJob: async () => { jobs++; if (jobs === 1) throw Object.assign(new Error("busy"), { status: 503 }); return { job_id: "J2" }; } });
  f.select(file()); uploads[0].d.resolve({ preview_id: "P1" }); await tick();
  const t = f.translate(S, { minutes: 2, multiplier: 1 }); await tick();
  prepares[0].d.resolve({ minutes: 2, multiplier: 1 }); await t;
  assert.equal(f.state.phase, "error");
  const t2 = f.translate(S, { minutes: 2, multiplier: 1 }); await tick();
  uploads[1].d.resolve({ preview_id: "P2" }); await tick();
  prepares[1].d.resolve({ minutes: 2, multiplier: 1 }); await t2;
  assert.equal(f.state.jobId, "J2"); assert.equal(jobs, 2);
});

test("ActiveJob: finishing job goes straight to the player, no interstitial", () => {
  const src = readFileSync(new URL("../src/components/translate/ActiveJob.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(src, /Ready to watch|Watch it now/);
  assert.match(src, /nav\(`\/watch\/\$\{id\}`, \{ replace: true \}\)/);
  const watch = readFileSync(new URL("../src/pages/watch.tsx", import.meta.url), "utf8");
  assert.match(watch, />Translate another</);
});

test("Check cost waits for upload, prepares (detects) and shows exact quote without starting a job", async () => {
  const { f, log, uploads, prepares } = rig();
  f.select(file());
  const t = f.checkCost(S); await tick();
  assert.equal(f.state.phase, "preparing");
  uploads[0].d.resolve({ preview_id: "P1" }); await tick();
  prepares[0].d.resolve({ minutes: 40, multiplier: 1, detected_language: "en" }); await t;
  assert.equal(f.state.phase, "confirm"); assert.equal(f.state.exact.detected_language, "en");
  assert.ok(!log.some((x) => x[0] === "job"));
  await f.confirm(S);
  assert.deepEqual(log.at(-1), ["job", "P1", 40, 1]);
});

test("settings change after Check cost requotes from the prepared copy immediately; stale results ignored", async () => {
  const pend = [];
  const { f, log, uploads, prepares } = rig({ requote: (id, s, signal) => { const d = defer(); pend.push({ s, d, signal }); log.push(["requote", id, s.source_lang]); return d.p; } });
  f.select(file());
  const t = f.checkCost(S); uploads[0].d.resolve({ preview_id: "P1" }); await tick();
  prepares[0].d.resolve({ minutes: 40, multiplier: 1, detected_language: "en" }); await t;
  f.settingsChanged({ ...S, source_lang: "de" });
  assert.equal(f.state.phase, "requoting"); assert.equal(f.state.exact, null);
  f.settingsChanged({ ...S, source_lang: "yo" });
  assert.deepEqual(log.filter((x) => x[0] === "requote").map((x) => x[2]), ["de", "yo"]);
  assert.ok(pend[0].signal.aborted);
  await f.confirm(S); assert.ok(!log.some((x) => x[0] === "job"), "no job while requoting");
  pend[1].d.resolve({ minutes: 160, multiplier: 4 }); await tick();
  pend[0].d.resolve({ minutes: 40, multiplier: 1 }); await tick();
  assert.equal(f.state.phase, "confirm"); assert.equal(f.state.exact.multiplier, 4);
  assert.equal(log.filter((x) => x[0] === "prepare").length, 1, "transcript reused");
  await f.confirm({ ...S, source_lang: "yo" });
  assert.deepEqual(log.at(-1), ["job", "P1", 160, 4]);
});

test("upload completion auto-prepares once; inconclusive detection blocks start until explicit source requote", async () => {
  let starts = 0;
  const { f, uploads, prepares } = rig({
    startJob: async () => { starts++; return { job_id: "J" }; },
    requote: async (id, s) => ({ minutes: 4, multiplier: 2, detected_language: null, source_lang: s.source_lang, can_translate: true, preparation_complete: true, requires_source_confirmation: false }),
  });
  f.select(file()); f.autoPrepare(S); assert.equal(prepares.length, 0);
  uploads[0].d.resolve({ preview_id: "P1" }); await tick();
  f.autoPrepare(S); f.autoPrepare(S); await tick();
  assert.equal(prepares.length, 1);
  prepares[0].d.resolve({ minutes: 2, multiplier: 1, detected_language: null, can_translate: false, preparation_complete: true, requires_source_confirmation: true });
  await tick(); await tick();
  assert.equal(f.state.phase, "confirm");
  await f.confirm(S); assert.equal(starts, 0);
  const Y = { ...S, source_lang: "yo" };
  f.settingsChanged(Y); await tick(); await tick();
  assert.equal(f.state.exact.minutes, 4);
  await f.confirm(Y); assert.equal(starts, 1);
});
