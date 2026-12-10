import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
const ts = createRequire(import.meta.url)('typescript');
const code = ts.transpileModule(await readFile(new URL('../lib/translationDiagnostics.ts', import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
let stored;
const api = {};
new Function('require', 'exports', code)(() => ({
  default: { getItem: async () => stored ?? null, setItem: async (_key, value) => { stored = value; } },
}), api);
test('production does not collect diagnostic requests', () => {
  delete process.env.EXPO_PUBLIC_UNPUBLISHED_TEST_BUILD;
  assert.equal(api.beginTranslationRequest('https://test/api/translation/jobs'), null);
});
test('test diagnostics correlate responses and exclude query secrets, bodies and authentication headers', async () => {
  process.env.EXPO_PUBLIC_UNPUBLISHED_TEST_BUILD = '1';
  const event = api.beginTranslationRequest('https://test/api/translation/jobs/' + 'a'.repeat(32) + '?token=SECRET_QUERY');
  api.finishTranslationRequest(event, 404, {
    'X-AVT-Server-Instance-ID': 'server-test', 'X-AVT-Server-Started-At': '2026-10-19T20:00:00Z',
    Authorization: 'Bearer SECRET_HEADER', 'content-type': 'application/json; charset=utf-8',
  }, '{"detail":"SECRET_BODY"}');
  const report = await api.translationDiagnosticReport();
  assert.ok(!report.includes('SECRET'));
  const last = JSON.parse(report).requests.at(-1);
  assert.equal(last.serverInstanceId, 'server-test');
  assert.equal(last.serverStartedAt, '2026-10-19T20:00:00Z');
  assert.equal(last.status, 404);
  assert.equal(last.result, 'json_response');
  assert.equal(last.host, 'test');
  assert.ok(!last.path.includes('?'));
});
test('network errors do not retain raw messages or provider URLs', async () => {
  const event = api.beginTranslationRequest('https://test/api/translation/upload-intents', 'POST');
  api.failTranslationRequest(event, new Error('SECRET_PROVIDER_TOKEN'));
  const report = await api.translationDiagnosticReport();
  assert.ok(!report.includes('SECRET_PROVIDER_TOKEN'));
  assert.equal(JSON.parse(report).requests.at(-1).result, 'network_error');
});
