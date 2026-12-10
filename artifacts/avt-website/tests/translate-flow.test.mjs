import { test } from "node:test";
import assert from "node:assert/strict";
import { clientTiming, instantQuoteBody, uploadStageLabel } from "../src/lib/translate-flow.ts";
import { stageSteps, repairNote, pct } from "../src/lib/jobs.ts";

test("instant quote body keeps auto and exact settings", () => {
  assert.deepEqual(instantQuoteBody(61.5, "auto", "fr", false), { duration_sec: 61.5, source_lang: "auto", target_lang: "fr", add_subtitles: false });
  assert.equal(instantQuoteBody(10, "", "de", true).source_lang, "auto");
});

test("upload stages never claim preparation is finished at 100%", () => {
  assert.match(uploadStageLabel("uploading", 100), /Uploading/);
  assert.match(uploadStageLabel("checking", 100), /Checking language/);
  assert.doesNotMatch(uploadStageLabel("uploading", 100), /ready|finished preparing/i);
});

test("client timing is PII-free and ordered", () => {
  const t = clientTiming({ picked: 0, metadata: 12.4, quote: 300, uploadStart: 400, uploadEnd: 1400, prepared: 2000, confirmed: 2500 }, { duration_sec: 61.23, size: 2097152, name: "Secret Family.MP4" });
  assert.deepEqual(t, { metadata_ms: 12, quote_visible_ms: 300, upload_ms: 1000, preparation_ms: 600, confirmation_ms: 500, duration_sec: 61.2, size_mb: 2, ext: "mp4" });
  assert.ok(!JSON.stringify(t).includes("Secret"));
  assert.deepEqual(clientTiming({ picked: 5 }), {});
});

const base = { job_id: "j", filename: "f", target_lang: "fr", source_lang: "auto", detected_language: null, duration_sec: 100, minutes: 2, progress: 0.5, error: null, created_at: 0, expires_at: null, transcript: [], correction_used: false, watched: false };
test("stage steps and weighted overall progress use real counts, not playable duration", () => {
  const j = { ...base, stage: "dubbing", completed_duration_sec: 20, progress_details: { translated_lines: 40, total_lines: 40, voices_ready: 12, repair_lines: 2, repair_attempts: 3 }, stage_timings: { translating: 30 } };
  const s = stageSteps(j);
  assert.deepEqual(s.map((x) => x.state), ["done", "done", "done", "active", "waiting"]);
  assert.equal(s[3].done, 12); assert.equal(s[3].total, 40);
  assert.equal(pct(j), 57); // 5 preparing + 20 listening + 20 translation + 40*(12/40)
  assert.match(repairNote(j), /2 lines \(3 attempts\)/);
  const so = stageSteps({ ...j, subtitles_only: true, stage: "translating" });
  assert.ok(!so.some((x) => x.key === "dubbing"));
});

import { creditValue, newPreparationId, prepStageLabel } from "../src/lib/translate-flow.ts";
test("credit value uses the 15-minute pack rate in the server currency only", () => {
  const eur = { currency: "EUR", packs: [{ minutes: 15, amount: 4.5, currency: "EUR" }, { minutes: 60, amount: 15, currency: "EUR" }] };
  assert.equal(creditValue(3, eur), "€0.90");
  assert.equal(creditValue(3, { currency: "INR", packs: [{ minutes: 15, amount: 300, currency: "INR" }] }), "₹60");
  assert.equal(creditValue(3, { currency: "EUR", packs: [{ minutes: 15, amount: 4.5, currency: "USD" }] }), null);
  assert.equal(creditValue(3, { currency: "JPY", packs: [{ minutes: 15, amount: 4, currency: "JPY" }] }), null);
  assert.equal(creditValue(3, null), null);
});
test("preparation id is 32 hex and stages are labelled", () => {
  assert.match(newPreparationId(), /^[0-9a-f]{32}$/);
  assert.equal(newPreparationId((a) => a.fill(255)), "f".repeat(32));
  assert.match(prepStageLabel("transcribing"), /spoken language/);
  assert.match(prepStageLabel(null), /Receiving/);
});
