import { test } from "node:test";
import assert from "node:assert/strict";
import { TranslateFlow } from "../src/lib/translate-flow.ts";

const tick = (ms = 0) => new Promise(r => setTimeout(r, ms));
const settings = { target_lang: "ks", source_lang: "auto", add_subtitles: true, subtitles_only: true, audio_mode: "mute" };
function rig(over = {}) {
  let prepared = 0, jobs = 0, dropped = 0;
  const quotes = [];
  const f = new TranslateFlow({
    newId: () => "a".repeat(32),
    stage: async () => ({ preview_id: "P" }),
    prepare: async () => { prepared++; return { minutes: 30, multiplier: .5, detected_language: "kn", preparation_complete: true }; },
    requote: async (id, s) => { quotes.push(s); return { minutes: s.subtitles_only ? 30 : 75, detected_language: "kn", preparation_complete: true }; },
    startJob: async () => { jobs++; return { job_id: "J" }; },
    drop: () => { dropped++; },
    timeouts: { upload: 25, prepare: 25, quote: 25, start: 25 },
    ...over,
  });
  return { f, quotes, count: () => ({ prepared, jobs, dropped }) };
}
async function ready(r) { r.f.select({ name: "x.mp4" }); await tick(); await r.f.checkCost(settings); }

test("Kashmiri → Dogri, output kind, sound, and subtitle options reuse Kannada detection", async () => {
  const r = rig();
  await ready(r);
  for (const s of [
    { ...settings, target_lang: "doi" },
    { ...settings, subtitles_only: false },
    { ...settings, subtitles_only: false, add_subtitles: false },
    { ...settings, original_audio_percent: 25 },
  ]) {
    r.f.settingsChanged(s); await tick();
    assert.equal(r.f.state.phase, "confirm");
    assert.equal(r.f.state.exact.detected_language, "kn");
  }
  assert.deepEqual(r.count(), { prepared: 1, jobs: 0, dropped: 0 });
  assert.equal(r.quotes.length, 4);
  r.f.dispose();
});

test("stalled quote has a deadline and Try again requotes without upload or recognition", async () => {
  let stalled = true;
  const r = rig({ requote: () => stalled ? new Promise(() => {}) : Promise.resolve({ minutes: 30, detected_language: "kn", preparation_complete: true }) });
  await ready(r);
  r.f.settingsChanged({ ...settings, target_lang: "doi" });
  await tick(40);
  assert.equal(r.f.state.phase, "error");
  assert.match(r.f.state.err, /cost could not be verified/);
  assert.equal(r.f.state.previewId, "P");
  assert.equal(r.count().dropped, 0);
  stalled = false;
  r.f.settingsChanged();
  r.f.autoPrepare({ ...settings, target_lang: "doi" });
  await tick();
  assert.equal(r.f.state.phase, "confirm");
  assert.equal(r.count().prepared, 1);
  r.f.dispose();
});

test("upload, preparation and ambiguous submission waits all end without automatic submission replay", async () => {
  for (const phase of ["upload", "prepare", "start"]) {
    const key = { upload: "stage", prepare: "prepare", start: "startJob" }[phase];
    const r = rig({ [key]: () => new Promise(() => {}) });
    r.f.select({ name: "x.mp4" }); await tick();
    if (phase !== "upload") {
      if (phase === "prepare") void r.f.checkCost(settings);
      else { await r.f.checkCost(settings); void r.f.confirm(settings); }
    }
    await tick(40);
    assert.equal(phase === "upload" ? r.f.state.upload : r.f.state.phase, phase === "start" ? "uncertain" : "error");
    if (phase === "start") {
      await r.f.confirm(settings);
      assert.equal(r.f.state.phase, "uncertain");
    }
    r.f.dispose();
  }
});
