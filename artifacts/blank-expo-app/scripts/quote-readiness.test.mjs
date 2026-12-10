import test from "node:test";
import assert from "node:assert/strict";
import { needsSourceChoice, quoteReady, progressLabel, localMinutes, needsPriceConsent } from "../lib/quoteReadiness.ts";

const q = (o = {}) => ({ preparation_complete: true, requires_source_confirmation: false, detected_language: "fr", can_translate: true, unlimited: false, target_lang: "en", source_lang: "fr", minutes: 120, ...o });

test("conclusive detection is ready", () => assert.equal(quoteReady(q(), "en", "auto"), true));
test("inconclusive detection needs an explicit source", () => {
  const inc = q({ requires_source_confirmation: true, detected_language: null, can_translate: false });
  assert.equal(needsSourceChoice(inc, "auto"), true);
  assert.equal(quoteReady(inc, "en", "auto"), false);
});
test("null detection with finished preparation is never guessed", () => assert.equal(needsSourceChoice(q({ detected_language: null }), "auto"), true));
test("explicit source requote clears the requirement", () => {
  const re = q({ requires_source_confirmation: false, detected_language: null, source_lang: "yo", can_translate: true });
  assert.equal(needsSourceChoice(re, "yo"), false);
  assert.equal(quoteReady(re, "en", "yo"), true);
});
test("stale source or target is not ready", () => {
  assert.equal(quoteReady(q(), "de", "auto"), false);
  assert.equal(quoteReady(q(), "en", "yo"), false);
});
test("unfinished preparation is not ready", () => assert.equal(quoteReady(q({ preparation_complete: false }), "en", "auto"), false));
test("progress labels", () => {
  assert.equal(progressLabel({ phase: "uploading", pct: 42.4 }), "Uploading… 42%");
  assert.equal(progressLabel({ phase: "checking" }), "Checking language…");
  assert.equal(progressLabel(null), null);
});
test("local estimate", () => { assert.equal(localMinutes(2, 1), 5); assert.equal(localMinutes(60.2, 2), 122); });
test("higher African-source price requires consent once per quote", () => {
  assert.equal(needsPriceConsent(61, 122, null, "p1:122"), true);
  assert.equal(needsPriceConsent(61, 122, "p1:122", "p1:122"), false);
  assert.equal(needsPriceConsent(61, 183, "p1:122", "p1:183"), true);
  assert.equal(needsPriceConsent(61, 61, null, "k"), false);
  assert.equal(needsPriceConsent(109, 55, null, "lower"), false);
});

test("topSourceCandidates ranks, dedupes, filters unavailable, caps at 3", async () => {
  const { topSourceCandidates } = await import("../lib/quoteReadiness.ts");
  const list = [{ code: "es", probability: 0.3 }, { code: "pt", probability: 0.4 }, { code: "xx", probability: 0.9 }, { code: "es", probability: 0.2 }, { code: "it", probability: 0.1 }, { code: "fr", probability: 0.05 }, { code: 3, probability: 1 }];
  assert.deepEqual(topSourceCandidates(list, ["es", "pt", "it", "fr"]), ["pt", "es", "it"]);
  assert.deepEqual(topSourceCandidates(undefined, ["es"]), []);
  assert.equal(needsSourceChoice(q({ requires_source_confirmation: true, source_candidates: list }), "auto"), true);
  assert.equal(quoteReady(q({ requires_source_confirmation: true }), "en", "auto"), false);
});
