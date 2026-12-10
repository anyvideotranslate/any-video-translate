// Integration: real captionExport.ts + exportAccess.ts + translatedText.ts with mocked platform/network deps.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
const ts = createRequire(import.meta.url)('typescript');
const compile = async file => ts.transpileModule(await readFile(new URL(file, import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
const [accessCode, captionCode, textCode] = await Promise.all(['../lib/exportAccess.ts', '../lib/captionExport.ts', '../lib/translatedText.ts'].map(compile));
const id = 'c'.repeat(32);
const load = (code, deps) => { const m = { exports: {} }; new Function('require', 'exports', 'module', code)(n => { if (!(n in deps)) throw new Error('unmocked ' + n); return deps[n]; }, m.exports, m); return m.exports; };
const transcript = [
  { start: 0, text: 'வணக்கம். நீங்கள் எப்படி', speaker: 'A' }, { start: 1, text: 'இருக்கிறீர்கள்?', speaker: 'A' },
  { start: 2, text: 'नमस्ते। ठीक है', speaker: 'B' }, { start: 3, text: 'こんにちは。元気', speaker: 'C' }, { start: 4, text: 'ですか？', speaker: 'C' },
];
const EXPECTED = 'வணக்கம்.\nநீங்கள் எப்படி இருக்கிறீர்கள்?\nनमस्ते।\nठीक है\nこんにちは。\n元気ですか？\n';

function harness({ platform = 'android', downloadError = { status: 404 }, metaStatus = 200, body } = {}) {
  const state = { owner: true, metadata: [], tokens: 0, written: [], saved: [], body: body ?? { stage: 'done', expires_at: 1792600000, transcript }, metaStatus };
  const access = load(accessCode, {
    '@/lib/auth': { bearerHeaders: async get => ({ Authorization: `Bearer ${await get()}` }) },
    '@/lib/translation': { apiBase: () => 'https://api/x' },
    '@/lib/resilientRequest': { transientStatus: s => [408, 429, 500, 502, 503, 504].includes(s) },
    '@/lib/requestDeadline': { fetchTextWithDeadline: async (url, init) => {
      state.metadata.push({ url, auth: init.headers.Authorization });
      return { ok: state.metaStatus === 200, status: state.metaStatus, body: typeof state.body === 'string' ? state.body : JSON.stringify(state.body), headers: new Headers({ date: 'Tue, 20 Oct 2026 00:00:00 GMT' }) };
    } },
  });
  class Directory { constructor(...p) { this.uri = p.map(x => typeof x === 'string' ? x : x.uri).join('/'); } create() {} }
  class File { constructor(d, n) { this.uri = d.uri + '/' + n; this.exists = false; } create() { this.exists = true; } write(t) { state.written.push({ uri: this.uri, text: t, bytes: Buffer.from(t, 'utf8') }); } delete() {} }
  const captionExport = load(captionCode, {
    'expo-sharing': { isAvailableAsync: async () => true, shareAsync: async (uri, o) => { state.saved.push({ uri, mime: o.mimeType }); } },
    './resilientRequest': { fetchWithRetry: async () => { throw new Error('web fetch unused'); } },
    'react-native': { Platform: { OS: platform } },
    '@/lib/captions': { captionExportFile: (src, _j, kind) => ({ path: kind, name: kind === 'text' ? 'clip (Tamil).txt' : 'clip.srt', mime: kind === 'text' ? 'text/plain' : 'application/x-subrip', uti: 'public.plain-text' }) },
    '@/lib/translation': { apiBase: () => 'https://api/x' },
    '@/lib/mediaStoreSave': { mediaStoreSave: async (uri, name, mime) => { state.saved.push({ uri, name, mime }); return 'Saved to Downloads.'; } },
    '@/lib/nativeExportDownload': { nativeExportDownload: async () => { state.downloadCalls = (state.downloadCalls ?? 0) + 1; throw Object.assign(new Error('not available'), { retryable: false, ...downloadError }); } },
    'expo-file-system': { Directory, File, Paths: { cache: 'file:///cache' } },
    '@/lib/exportAccess': access,
    '@/lib/translatedText': load(textCode, {}),
  });
  const getToken = async () => `tok-${++state.tokens}`;
  return { state, captionExport, run: (kind = 'text') => captionExport.exportCaptionFile(kind, id, 'clip.mp4', getToken, () => state.owner), getToken };
}

test('404 on /text: re-fetches owned metadata with fresh auth and saves UTF-8 sentence-per-line text', async () => {
  const h = harness();
  assert.equal(await h.run(), 'Saved to Downloads.');
  assert.equal(h.state.metadata.length, 1, 'fresh metadata fetched for the fallback');
  assert.equal(h.state.metadata[0].url, `https://api/x/jobs/${id}`);
  assert.match(h.state.metadata[0].auth, /^Bearer tok-\d+$/);
  assert.equal(h.state.written.length, 1);
  assert.equal(h.state.written[0].text, EXPECTED);
  assert.equal(h.state.written[0].bytes.toString('utf8'), EXPECTED, 'UTF-8 round trip');
  assert.deepEqual(h.state.saved.map(s => [s.name, s.mime]), [['clip (Tamil).txt', 'text/plain']]);
});

test('iOS: fallback file goes through the share sheet', async () => {
  const h = harness({ platform: 'ios' });
  assert.match(await h.run(), /save\/share sheet/);
  assert.equal(h.state.saved.length, 1);
});

for (const status of [401, 403, 410, 500]) {
  test(`${status} on /text never falls back`, async () => {
    const h = harness({ downloadError: { status, message: 'denied' } });
    await assert.rejects(h.run(), /Couldn't download the text file/);
    assert.equal(h.state.metadata.length, 0); assert.equal(h.state.written.length, 0); assert.equal(h.state.saved.length, 0);
  });
}

test('SRT 404 never uses the text fallback', async () => {
  const h = harness();
  await assert.rejects(h.run('subtitles'), /subtitle file/);
  assert.equal(h.state.metadata.length, 0); assert.equal(h.state.written.length, 0);
});

test('missing/unowned metadata (404 job) blocks fallback', async () => {
  const h = harness({ metaStatus: 404, body: { detail: { code: 'translation_not_found' } } });
  await assert.rejects(h.run(), /couldn't be found/);
  assert.equal(h.state.written.length, 0); assert.equal(h.state.saved.length, 0);
});

test('auth failure on metadata blocks fallback', async () => {
  const h = harness({ metaStatus: 401, body: {} });
  await assert.rejects(h.run(), /Sign in again/);
  assert.equal(h.state.written.length, 0);
});

test('expired job blocks fallback (server 410 and server-clock expiry)', async () => {
  const a = harness({ metaStatus: 410, body: { detail: { code: 'translation_expired' } } });
  await assert.rejects(a.run(), /expired after 24 hours/);
  const b = harness({ body: { stage: 'done', expires_at: 1700000000, transcript } });
  await assert.rejects(b.run(), /expired after 24 hours/);
  assert.equal(a.state.written.length + b.state.written.length, 0);
});

test('unfinished job blocks fallback', async () => {
  const h = harness({ body: { stage: 'dubbing', expires_at: 1792600000, transcript } });
  await assert.rejects(h.run(), /has not finished/);
  assert.equal(h.state.written.length, 0);
});

test('account change before or during fallback blocks it', async () => {
  const h = harness();
  h.state.owner = false;
  await assert.rejects(h.run(), /account changed/);
  assert.equal(h.state.metadata.length, 0);
  const h2 = harness();
  const orig = h2.state;
  // Flip ownership once metadata arrives (mid-request).
  const fetchCount = () => orig.metadata.length;
  const run = h2.captionExport.exportCaptionFile('text', id, 'clip.mp4', h2.getToken, () => fetchCount() === 0 || (orig.flipped = true, false));
  await assert.rejects(run, /account changed/);
  assert.equal(orig.written.length, 0); assert.equal(orig.saved.length, 0);
});

test('empty or absent transcript produces no file', async () => {
  for (const t of [[], undefined, [{ text: '  ' }]]) {
    const h = harness({ body: { stage: 'done', expires_at: 1792600000, transcript: t } });
    await assert.rejects(h.run(), /No translated text/);
    assert.equal(h.state.written.length, 0);
  }
});
