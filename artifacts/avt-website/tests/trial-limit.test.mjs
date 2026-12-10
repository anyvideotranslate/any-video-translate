import { test } from "node:test";
import assert from "node:assert/strict";
import { TRIAL_INDIVIDUAL_MESSAGE, TRIAL_SITE_MESSAGE, trialLimitMessageForCode, trialLimitMessageFromBody, isTrialLimitMessage } from "../src/lib/trial-limit.ts";
import { friendlyText } from "../src/lib/translation-failure.ts";

test("codes map to the exact approved copy", () => {
  assert.equal(TRIAL_INDIVIDUAL_MESSAGE, "You’ve used today’s free translations. Buy minutes to keep going, or come back tomorrow.");
  assert.equal(TRIAL_SITE_MESSAGE, "Free translations are temporarily paused because today’s service limit has been reached. Buy minutes to keep going, or come back tomorrow.");
  assert.equal(trialLimitMessageForCode("trial_account_limit"), TRIAL_INDIVIDUAL_MESSAGE);
  assert.equal(trialLimitMessageForCode("trial_device_limit"), TRIAL_INDIVIDUAL_MESSAGE);
  assert.equal(trialLimitMessageForCode("trial_site_limit"), TRIAL_SITE_MESSAGE);
  assert.equal(trialLimitMessageForCode("other"), null);
  assert.equal(trialLimitMessageFromBody({ error: "x", code: "trial_site_limit" }), TRIAL_SITE_MESSAGE);
  assert.equal(trialLimitMessageFromBody({ error: { code: "trial_device_limit" } }), TRIAL_INDIVIDUAL_MESSAGE);
});
test("fallback recognises only the exact messages and friendlyText keeps them", () => {
  assert.ok(isTrialLimitMessage(" " + TRIAL_SITE_MESSAGE));
  assert.ok(!isTrialLimitMessage("Upload failed. Try again."));
  assert.equal(friendlyText(TRIAL_INDIVIDUAL_MESSAGE), TRIAL_INDIVIDUAL_MESSAGE);
  assert.equal(friendlyText(TRIAL_SITE_MESSAGE), TRIAL_SITE_MESSAGE);
});
