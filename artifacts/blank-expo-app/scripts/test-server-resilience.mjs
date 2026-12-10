import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { retryRequest, fetchWithRetry, networkMessage, subscribeNetwork } from '../lib/resilientRequest.ts';
const ts = createRequire(import.meta.url)('typescript');
const load = async (file, dependencies) => {
  const exports = {};
  const code = ts.transpileModule(await readFile(new URL(file, import.meta.url), 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  new Function('require', 'exports', code)(name => {
    if (!(name in dependencies)) throw new Error(`Unstubbed ${name}`);
    return dependencies[name];
  }, exports);
  return exports;
};
test('safe reads try at most three times, announce retry, then clear notice', async () => {
  let calls = 0;
  const notices = [];
  const unsubscribe = subscribeNetwork(() => notices.push(networkMessage()));
  const result = await retryRequest(async () => ({ status: ++calls < 3 ? 502 : 200 }), { sleep: async () => {} });
  unsubscribe();
  assert.equal(calls, 3);
  assert.equal(result.status, 200);
  assert.match(notices[0], /Trying again/);
  assert.equal(notices.at(-1), null);
});
test('price check retries but a job submission is never replayed', async () => {
  for (const [safe, expected] of [[true, 3], [false, 1]]) {
    let calls = 0;
    await retryRequest(async () => { calls++; return { status: 503 }; }, { safe, sleep: async () => {} });
    assert.equal(calls, expected);
  }
});
test('exhausted network failures expose only a friendly message and reference', async () => {
  let calls = 0;
  await assert.rejects(retryRequest(async () => { calls++; throw Error('POST /api/private (502)'); }, { sleep: async () => {} }),
    error => /Please try again in a moment.*Reference: AVT-/.test(error.message)
      && !/POST|\/api|502/.test(error.message));
  assert.equal(calls, 3);
});
test('unauthorized responses are not retried and cancellation prevents retries', async () => {
  let calls = 0;
  await retryRequest(async () => { calls++; return { status: 401 }; });
  assert.equal(calls, 1);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(retryRequest(async () => { calls++; return { status: 200 }; }, { signal: controller.signal }), { name: 'AbortError' });
  assert.equal(calls, 1);
});
test('fetch wrapper never retries a POST', async () => {
  const prior = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls++; return new Response('{}', { status: 502 }); };
  try { await fetchWithRetry('/jobs', { method: 'POST' }); assert.equal(calls, 1); }
  finally { globalThis.fetch = prior; }
});
test('bundled/cached catalog survives empty, malformed and unavailable server data', async () => {
  const bundled = JSON.parse(await readFile(new URL('../lib/bundled-languages.json', import.meta.url)));
  let saved = null, broken = false;
  const api = await load('../lib/languageCatalogCache.ts', {
    '@react-native-async-storage/async-storage': { __esModule: true, default: {
      getItem: async () => { if (broken) throw Error('offline'); return saved; },
      setItem: async (_key, value) => { saved = value; },
    } },
    './bundled-languages.json': { __esModule: true, default: bundled },
    './translation': { apiBase: () => 'https://test.invalid/api/translation' },
  });
  assert.ok((await api.readLanguageCatalog()).length >= 100);
  assert.equal(api.validCatalog([]), false);
  assert.equal(api.validCatalog([{}]), false);
  assert.equal(api.validCatalog([...bundled, bundled[0]]), false);
  const updated = bundled.map(l => ({ ...l, name: `${l.name} updated` }));
  await api.cacheLanguageCatalog(updated);
  assert.deepEqual(await api.readLanguageCatalog(), updated);
  saved = 'broken';
  assert.deepEqual(await api.readLanguageCatalog(), bundled);
  broken = true;
  assert.deepEqual(await api.readLanguageCatalog(), bundled);
});
test('last-known balance cache is account/server scoped and never invents a balance', async () => {
  const store = new Map();
  let server = 'live';
  const api = await load('../lib/balanceCache.ts', {
    '@react-native-async-storage/async-storage': { __esModule: true, default: {
      getItem: async key => store.get(key) ?? null,
      setItem: async (key, value) => store.set(key, value),
    } },
    './translation': { apiBase: () => server },
  });
  assert.equal(await api.readDisplayBalance('a'), null);
  const known = { owner: 'a', value: 87, unlimited: false };
  await api.saveDisplayBalance(known);
  assert.deepEqual(await api.readDisplayBalance('a'), known);
  assert.equal(await api.readDisplayBalance('b'), null);
  server = 'development';
  assert.equal(await api.readDisplayBalance('a'), null);
});
