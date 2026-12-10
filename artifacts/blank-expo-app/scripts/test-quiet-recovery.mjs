import test from 'node:test';
import assert from 'node:assert/strict';
import { retryRequest, networkMessage, subscribeNetwork } from '../lib/resilientRequest.ts';

test('optional background reads retry without announcing network trouble', async () => {
  let calls = 0, announcements = 0;
  const unsubscribe = subscribeNetwork(() => announcements++);
  try {
    const response = await retryRequest(async () => ({ status: ++calls < 3 ? 503 : 200 }),
      { quiet: true, sleep: async () => {} });
    assert.equal(response.status, 200);
    assert.equal(calls, 3);
    assert.equal(announcements, 0);
    assert.equal(networkMessage(), null);
  } finally { unsubscribe(); }
});

test('permanent format failures are neither replayed nor replaced by a generic reference', async () => {
  let calls = 0;
  const failure = Object.assign(new Error('The text file is unavailable.'), { status: 404, retryable: false });
  await assert.rejects(retryRequest(async () => { calls++; throw failure; }, { sleep: async () => {} }),
    error => error === failure);
  assert.equal(calls, 1);
});

test('transient HTTP failures retain action context after bounded retries', async () => {
  let calls = 0;
  const failure = Object.assign(new Error("Couldn't load the download link."), { status: 503, retryable: true });
  await assert.rejects(retryRequest(async () => { calls++; throw failure; }, { sleep: async () => {} }),
    error => error === failure);
  assert.equal(calls, 3);
});
