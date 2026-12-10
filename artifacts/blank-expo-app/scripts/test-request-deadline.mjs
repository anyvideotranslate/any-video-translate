import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
const ts = createRequire(import.meta.url)('typescript');
const code = ts.transpileModule(await readFile(new URL('../lib/requestDeadline.ts', import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
const exports = {};
const resilient = await import('../lib/resilientRequest.ts');
new Function('require', 'exports', code)(name => name === './resilientRequest' ? resilient : ({
  beginTranslationRequest: () => null, finishTranslationRequest() {}, failTranslationRequest() {},
}), exports);
const { withDeadline, fetchTextWithDeadline } = exports;

test('hung operation settles with a retryable timeout and calls cancellation', async () => {
  let cancelled = 0;
  await assert.rejects(withDeadline(new Promise(() => {}), 10, 'Please try again.', () => cancelled++),
    { name: 'RequestTimeoutError', message: 'Please try again.' });
  assert.equal(cancelled, 1);
});
test('success and original errors are preserved', async () => {
  assert.equal(await withDeadline(Promise.resolve(7), 100, 'timeout'), 7);
  const error = new Error('original');
  await assert.rejects(withDeadline(Promise.reject(error), 100, 'timeout'), actual => actual === error);
});
test('a stalled response body, not just stalled headers, times out and aborts transport', async () => {
  const original = globalThis.fetch;
  let signal;
  globalThis.fetch = async (_url, options) => {
    signal = options.signal;
    return { text: () => new Promise(() => {}) };
  };
  try {
    await assert.rejects(fetchTextWithDeadline('/test', {}, 10, 'Try again.'), /try again.*Reference: AVT-/i);
    assert.equal(signal.aborted, true);
  } finally { globalThis.fetch = original; }
});
test('the complete response is retained for safe error classification', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => new Response('{"detail":"missing"}', { status: 404 });
  try {
    const r = await fetchTextWithDeadline('/test', {}, 100);
    assert.equal(r.ok, false);
    assert.equal(r.status, 404);
    assert.equal(await r.text(), '{"detail":"missing"}');
    assert.deepEqual(await r.json(), { detail: 'missing' });
  } finally { globalThis.fetch = original; }
});
test('caller cancellation propagates while a request is still in flight', async () => {
  const original = globalThis.fetch;
  const parent = new AbortController();
  let child;
  globalThis.fetch = (_url, options) => new Promise((_resolve, reject) => {
    child = options.signal;
    child.addEventListener('abort', () => reject(Object.assign(new Error('Stopped.'), { name: 'AbortError' })));
  });
  try {
    const pending = fetchTextWithDeadline('/test', { signal: parent.signal }, 1000);
    parent.abort();
    await assert.rejects(pending, { name: 'AbortError' });
    assert.equal(child.aborted, true);
  } finally { globalThis.fetch = original; }
});
