import assert from 'node:assert/strict';
import { estimateTranslationMinutes, hasInsufficientMinutes } from '../lib/confirmEstimate.ts';

assert.equal(estimateTranslationMinutes([1]), 1);
assert.equal(estimateTranslationMinutes([60]), 1);
assert.equal(estimateTranslationMinutes([60.01]), 2);
assert.equal(estimateTranslationMinutes([188]), 4);
assert.equal(estimateTranslationMinutes([61, 61]), 4, 'round each file separately');
assert.equal(estimateTranslationMinutes([1, 1, 1]), 3, 'each file has a one-minute minimum');
for (const durations of [[], [null], [1, undefined], [0], [-1], [NaN], [Infinity]]) {
  assert.equal(estimateTranslationMinutes(durations), null, 'do not invent a cost for unknown/invalid length');
}
assert.equal(hasInsufficientMinutes(null, 4, 1), false, 'unknown balance is not zero');
assert.equal(hasInsufficientMinutes(4, 4, 1), false);
assert.equal(hasInsufficientMinutes(3, 4, 1), true);
assert.equal(hasInsufficientMinutes(0, null, 1), true, 'even unknown length has a one-minute minimum');
assert.equal(hasInsufficientMinutes(1, null, 2), true);
assert.equal(hasInsufficientMinutes(5, null, 1), false);
assert.equal(hasInsufficientMinutes(0, null, 0), false);
console.log('Confirm estimates and shortfall checks passed.');