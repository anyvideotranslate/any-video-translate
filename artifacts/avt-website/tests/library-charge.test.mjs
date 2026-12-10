import { test } from "node:test";
import assert from "node:assert/strict";
import { chargeLine, chargedSeconds, chargeMultiplier, failureLabel, fmtSeconds } from "../src/lib/library-charge.ts";
import { fmtLeft } from "../src/lib/jobs.ts";

test("charges are m:ss with the rate only when not 1x", () => {
  assert.equal(chargeLine({ minutes: 24, duration_sec: 6, confirmed_multiplier: 4 }, "Yorùbá"), "0:24 · Yorùbá 4×");
  assert.equal(chargeLine({ minutes: 95, duration_sec: 95, confirmed_multiplier: 1 }, "French"), "1:35");
  assert.equal(chargeLine({ minutes: 60, duration_sec: 120, confirmed_multiplier: 0.5 }, "Hindi"), "1:00 · Hindi 0.5×");
  assert.equal(fmtSeconds(3725), "1:02:05");
});
test("historical rate derived only when reliable; never a hardcoded universal rate", () => {
  assert.equal(chargeMultiplier({ minutes: 240, duration_sec: 120 }), 2);
  assert.equal(chargeMultiplier({ minutes: 45, duration_sec: 180 }), 0.25);
  assert.equal(chargeMultiplier({ minutes: 5, duration_sec: 2 }), null); // 5-second minimum
  assert.equal(chargeMultiplier({ minutes: 137, duration_sec: 100 }), null); // no known rate
  assert.equal(chargeLine({ minutes: 24, duration_sec: 6 }, "Yorùbá"), "0:24");
});
test("failure labels need authoritative ledger evidence", () => {
  assert.equal(failureLabel({ billing_refunded: true }), "Didn’t finish · refunded");
  assert.equal(failureLabel({ billing_released: true }), "Didn’t finish · not charged");
  assert.equal(failureLabel({ billing_checked: false }), "Didn’t finish · checking balance");
  assert.equal(failureLabel({}), "Didn’t finish · checking balance");
});
test("retention countdown reads Deleted in N h, then minutes", () => {
  const now = 1_000_000;
  assert.equal(fmtLeft(now + 23.6 * 3600, now), "Deleted in 23 h");
  assert.equal(fmtLeft(now + 59 * 60 + 10, now), "Deleted in 60 min");
  assert.equal(fmtLeft(now + 12 * 60, now), "Deleted in 12 min");
  assert.equal(fmtLeft(now + 5, now), "Deleted in 1 min");
});
test("charges use the ledger, not the quote", () => {
  assert.equal(chargeLine({ minutes: 24, consumed_minutes: 12, partial: true, confirmed_multiplier: 4, stage: "done" }, "Yorùbá"), "0:12 · Yorùbá 4×");
  assert.equal(chargeLine({ minutes: 24, stage: "failed", billing_released: true, confirmed_multiplier: 4 }, "Yorùbá"), "0:00 · Yorùbá 4×");
  assert.equal(chargeLine({ minutes: 24, stage: "failed", billing_refunded: true, consumed_minutes: 0 }, "French"), "0:00");
  assert.equal(chargeLine({ minutes: 24, stage: "failed", billing_refunded: true, consumed_minutes: 9 }, "French"), "0:09");
  assert.equal(chargeLine({ minutes: 24, stage: "failed", billing_checked: false }, "French"), null);
  assert.equal(chargedSeconds({ minutes: 24, stage: "done" }), 24);
  assert.equal(chargedSeconds({ minutes: 24, stage: "done", consumed_minutes: 30 }), 30);
});
