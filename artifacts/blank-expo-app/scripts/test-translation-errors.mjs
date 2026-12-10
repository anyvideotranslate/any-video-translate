import assert from 'node:assert/strict';
import { test } from 'node:test';
import { messageFromResponse } from '../lib/translationErrors.ts';
import { TRIAL_INDIVIDUAL_MESSAGE, TRIAL_SITE_MESSAGE } from '../lib/trialLimit.ts';

test('trial codes and exact fallback sentences preserve approved Buy minutes messages',()=>{
  for(const code of ['trial_account_limit','trial_device_limit','trial_site_limit']) {
    const expected=code==='trial_site_limit'?TRIAL_SITE_MESSAGE:TRIAL_INDIVIDUAL_MESSAGE;
    assert.equal(messageFromResponse(JSON.stringify({code,detail:'ignored'}),429),expected);
    assert.equal(messageFromResponse(JSON.stringify({detail:expected}),429),expected);
  }
});

test('API explanations survive both worker and gateway error formats', () => {
  assert.equal(messageFromResponse('{"detail":"This video needs 5 credits. You have 2 available."}', 402),
    'Not enough minutes: needs 5, you have 2');
  assert.equal(messageFromResponse('{"error":"This account is being deleted or has been deleted."}', 403),
    'This account is being deleted or has been deleted.');
  assert.equal(messageFromResponse('{"detail":"Try again tomorrow."}', 429), 'Try again tomorrow.');
});
test('missing JSON or malformed errors still explain identity, credit and usage denials', () => {
  for (const body of ['<html>private gate</html>', 'null', '{}', '{"detail":[],"error":42}', '{"detail":""}']) {
    assert.match(messageFromResponse(body, 401), /Sign in/);
    assert.match(messageFromResponse(body, 402), /minutes/);
    assert.match(messageFromResponse(body, 429), /usage limit/);
    assert.match(messageFromResponse(body, 503), /Please try again in a moment.*Reference: AVT-/);
    assert.equal(messageFromResponse(body), null);
  }
});
