import { test } from "node:test";
import assert from "node:assert/strict";
import { billingPending, failureMessage, friendlyText, retryErrorMessage, supportReference, NO_CHARGE_MESSAGE } from "../src/lib/translation-failure.ts";

test("no-charge claim only when billing_released is true", () => {
  assert.equal(failureMessage({ job_id: "x", billing_released: true }), "We couldn't finish this translation. You weren't charged.");
  for (const b of [false, null, undefined]) assert.notEqual(failureMessage({ job_id: "x", billing_released: b }), NO_CHARGE_MESSAGE);
  assert.match(failureMessage({ job_id: "x" }), /checking your balance/);
});
test("support reference uses server value or deterministic fallback", () => {
  assert.equal(supportReference({ job_id: "abc", support_reference: "AVT-ZZ12" }), "AVT-ZZ12");
  assert.equal(supportReference({ job_id: "9f8e7d6c-5b4a-1234" }), "AVT-9F8E7D6C");
  assert.equal(supportReference({ job_id: "9f8e7d6c5b4a", support_reference: "  " }), "AVT-9F8E7D6C");
});
test("technical text is replaced, actionable validation kept", () => {
  for (const raw of ["Sarvam HTTP 429", "Gemini 503 Service Unavailable", "Traceback (most recent call last)", "Request failed (500)", "{\"error\":\"x\"}", "ECONNRESET"])
    assert.doesNotMatch(friendlyText(raw), /Sarvam|Gemini|429|503|Traceback|500|ECONN|\{/);
  assert.equal(friendlyText("Choose a file under 50 MB."), "Choose a file under 50 MB.");
  assert.equal(friendlyText("Not enough minutes: needs 4, you have 2"), "Not enough minutes: needs 4, you have 2");
});
test("retry errors: network and 5xx are uncertain, 4xx friendly", () => {
  assert.equal(retryErrorMessage(new TypeError("Failed to fetch")).uncertain, true);
  assert.equal(retryErrorMessage({ status: 502, message: "Bad gateway" }).uncertain, true);
  const r = retryErrorMessage(Object.assign(new Error("OpenAI quota exceeded"), { status: 400 }));
  assert.equal(r.uncertain, false); assert.doesNotMatch(r.message, /OpenAI|quota/);
});
test("provider names alone are treated as technical", () => {
  for (const raw of ["Spitch could not process this audio", "Intron returned an empty transcript", "Sarvam voice unavailable", "Gemini failed", "ElevenLabs voice error", "spitch", "INTRON timeout"])
    assert.doesNotMatch(friendlyText(raw), /spitch|intron|sarvam|gemini|elevenlabs/i, raw);
});
import { friendlyServiceDetail } from "../src/lib/translation-failure.ts";
test("translate page load errors drop HTTP codes but keep sign-in guidance", () => {
  assert.equal(friendlyServiceDetail({ status: 503, message: "Bad gateway" }), "");
  assert.equal(friendlyServiceDetail(new TypeError("Failed to fetch")), "");
  assert.equal(friendlyServiceDetail(Object.assign(new Error("Spitch upstream"), { status: 400 })), "");
  assert.match(friendlyServiceDetail({ status: 401 }), /sign-in/);
  assert.equal(friendlyServiceDetail(Object.assign(new Error("Choose a shorter video."), { status: 400 })), "Choose a shorter video.");
});
test("unknown non-actionable text falls back; actionable validation survives", () => {
  for (const raw of ["Worker crashed", "Something exploded", "Job 42 died", "Spitch", "Intron", "Pipeline stalled at stage 3"])
    assert.equal(friendlyText(raw, "FALLBACK"), "FALLBACK", raw);
  for (const ok of ["Choose a file under 50 MB.", "Sign in again to continue.", "This video is too long. Choose a shorter one.", "Not enough minutes: needs 4, you have 2"])
    assert.equal(friendlyText(ok, "FALLBACK"), ok);
});
test("billingPending only for failed with billing_checked === false", () => {
  assert.equal(billingPending({ stage: "failed", billing_checked: false }), true);
  for (const j of [{ stage: "failed" }, { stage: "failed", billing_checked: true }, { stage: "failed", billing_checked: null }, { stage: "translating", billing_checked: false }, null])
    assert.equal(billingPending(j), false);
});
