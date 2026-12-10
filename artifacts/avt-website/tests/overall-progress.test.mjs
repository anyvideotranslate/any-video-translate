import test from "node:test";
import assert from "node:assert/strict";
import { pct, progressHighWater, isFinishing } from "../../../lib/api-client-react/src/translation-progress.ts";

test("overall progress includes completed earlier phases, not only playable output", () => {
  const j = { stage: "translating", completed_duration_sec: 0, duration_sec: 53,
    progress_details: { total_lines: 10, translated_lines: 0, voices_ready: 0 } };
  assert.equal(pct(j), 25);
  assert.equal(pct({ ...j, progress_details: { ...j.progress_details, translated_lines: 5 } }), 35);
  assert.equal(pct({ ...j, stage: "dubbing", progress_details: { total_lines: 10, translated_lines: 10, voices_ready: 5 } }), 65);
});
test("subtitles-only leaves out voices and reweights the other phases", () => {
  const j = { stage: "translating", subtitles_only: true, progress_details: { total_lines: 10, translated_lines: 0 } };
  assert.equal(pct(j), 41);
  assert.equal(pct({ ...j, progress_details: { total_lines: 10, translated_lines: 5 } }), 58);
  assert.equal(pct({ ...j, stage: "mixing", progress_details: { total_lines: 10, placed_lines: 10 } }), 99);
});
test("high water never falls on out-of-order polls or overlapping phases and resets per job/owner", () => {
  let previous = { key: "", value: 0 };
  for (const stage of ["translating", "dubbing", "translating", "extracting", "mixing", "settling"]) {
    const next = progressHighWater(previous, "owner:a", { stage, progress: .99,
      progress_details: { total_lines: 100, translated_lines: 60, voices_ready: 40 } });
    assert.ok(next.value >= previous.value);
    assert.ok(next.value < 100);
    previous = next;
  }
  assert.equal(progressHighWater(previous, "owner:a", { stage: "done" }).value, 100);
  assert.equal(progressHighWater(previous, "other:b", { stage: "queued" }).value, 0);
});
test("completed-through text is only shown during finishing or after completion", () => {
  for (const stage of ["queued", "extracting", "transcribing", "translating", "dubbing"]) assert.equal(isFinishing({ stage }), false);
  for (const stage of ["mixing", "muxing", "settling", "done"]) assert.equal(isFinishing({ stage }), true);
});
