import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
const ts = createRequire(import.meta.url)('typescript');
const compile = async file => ts.transpileModule(await readFile(new URL(file, import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
const accessCode = await compile('../lib/exportAccess.ts');
const nativeCode = await compile('../lib/nativeExportDownload.ts');
const id = 'a'.repeat(32);
function harness() {
  const state = { status: 200, body: { stage: 'done', expires_at: 1792600000 },
    owner: true, tokens: 0, metadata: [], downloads: [], files: new Map(), cancelled: 0,
    downloadStatus: 200, error: null, zeroBytes: false, diagnostics: [] };
  const getToken = async () => `fresh-token-${++state.tokens}`;
  const owns = () => state.owner;
  const auth = { bearerHeaders: async get => ({ Authorization: `Bearer ${await get()}` }) };
  const access = {};
  new Function('require', 'exports', accessCode)(name => ({
    '@/lib/auth': auth, '@/lib/translation': { apiBase: () => 'https://current/api/translation' },
    '@/lib/resilientRequest': { transientStatus: status => [408, 425, 429, 500, 502, 503, 504].includes(status) },
    '@/lib/requestDeadline': { fetchTextWithDeadline: async (url, init) => {
      state.metadata.push({ url, ...init });
      if (state.error === 'offline') throw new Error('PRIVATE_NETWORK_DETAIL');
      return { ok: state.status === 200, status: state.status, body: JSON.stringify(state.body),
        headers: new Headers({ date: 'Tue, 20 Oct 2026 00:00:00 GMT' }) };
    } },
  })[name], access);
  class Directory {
    constructor(...parts) { this.uri = parts.map(p => typeof p === 'string' ? p : p.uri).join('/'); }
    create() {}
  }
  class File {
    constructor(folder, name) { this.uri = folder.uri + '/' + name; }
    get exists() { return state.files.has(this.uri); }
    get size() { return state.files.get(this.uri)?.length ?? 0; }
    async text() { return state.files.get(this.uri)?.toString() ?? ''; }
    delete() { state.files.delete(this.uri); }
    move(to) { state.files.set(to.uri, state.files.get(this.uri)); state.files.delete(this.uri); this.uri = to.uri; }
  }
  const api = {};
  const deps = {
    'expo-file-system': { Directory, File, Paths: { cache: 'file:///cache' } },
    'expo-file-system/legacy': { createDownloadResumable: (url, uri, options) => ({
      cancelAsync: async () => { state.cancelled++; },
      downloadAsync: async () => {
        state.downloads.push({ url, uri, ...options });
        state.files.set(uri, Buffer.from(state.zeroBytes ? '' : state.downloadStatus === 200 ? 'complete-media' : '{"detail":{"code":"translation_expired"}}'));
        if (state.error && state.error !== 'offline') throw state.error;
        return { uri, status: state.downloadStatus, headers: { 'content-type': 'video/mp4' } };
      },
    }) },
    '@/lib/exportAccess': access,
    '@/lib/requestDeadline': { withDeadline: async work => work },
    // Retry policy has its own tests; keep these per-attempt export assertions.
    '@/lib/resilientRequest': { retryRequest: async work => work() },
    '@/lib/translationDiagnostics': {
      beginTranslationRequest: () => ({ requestId: 'b'.repeat(32) }),
      finishTranslationRequest: (_e, status) => state.diagnostics.push({ status }),
      failTranslationRequest: (_e, error, phase) => state.diagnostics.push({ phase, code: error?.code }),
    },
  };
  new Function('require', 'exports', nativeCode)(name => {
    assert.ok(name in deps, name); return deps[name];
  }, api);
  return { state, access, api, getToken, owns, url: `https://old/api/translation/jobs/${id}/result?oldToken=discard-me` };
}
test('every tap revalidates owned metadata, gets fresh auth and rebuilds the current route', async () => {
  const h = harness();
  for (let i = 0; i < 2; i++) await h.api.nativeExportDownload(h.url, h.getToken, h.owns, 'video (Tamil).mp4');
  assert.equal(h.state.metadata.length, 2);
  assert.equal(h.state.downloads.length, 2);
  assert.equal(h.state.tokens, 4);
  assert.ok(h.state.downloads.every(d => d.url === `https://current/api/translation/jobs/${id}/result`));
  assert.notEqual(h.state.downloads[0].uri, h.state.downloads[1].uri);
  assert.equal(h.state.downloads[1].headers.Authorization, 'Bearer fresh-token-4');
  assert.ok(h.state.metadata.every(r => r.cache === 'no-store'));
  assert.equal(h.state.files.size, 2);
});
test('video, captioned MP4, SRT and voice-note filenames retain the correct extension', async () => {
  for (const [endpoint, name] of [['result', 'voice (Tamil).m4a'], ['result', 'video.mp4'],
    ['download', 'video (subtitles).mp4'], ['subtitles', 'video.srt'], ['text', 'video.txt']]) {
    const h = harness();
    const file = await h.api.nativeExportDownload(h.url.replace('/result?', `/${endpoint}?`), h.getToken, h.owns, name);
    assert.ok(file.uri.endsWith('/' + name));
    assert.equal(file.size, 14);
    assert.ok(h.state.downloads[0].url.endsWith('/' + endpoint));
  }
});
test('offline, 503 and an HTML 404 are connection errors, never expiry claims', async () => {
  for (const kind of ['offline', 503, 404]) {
    const h = harness();
    if (kind === 'offline') h.state.error = 'offline'; else { h.state.status = kind; h.state.body = '<html>edge</html>'; }
    await assert.rejects(h.api.nativeExportDownload(h.url, h.getToken, h.owns), { message: h.access.SERVER_UNREACHABLE });
    assert.equal(h.state.downloads.length, 0);
  }
});
test('expiry requires confirmed 24-hour metadata or an explicit server expiry code', async () => {
  const h = harness();
  h.state.body.expires_at = 1792454399;
  await assert.rejects(h.api.nativeExportDownload(h.url, h.getToken, h.owns), /expired after 24 hours/);
  assert.equal(h.state.downloads.length, 0);
  assert.equal(h.access.exportHttpError(410, '{}').message, h.access.SERVER_UNREACHABLE);
  assert.equal(h.access.exportHttpError(410, '{"detail":{"code":"translation_expired"}}').message, h.access.FILE_EXPIRED);
  assert.ok(!h.access.exportHttpError(404, '{"detail":{"code":"translation_not_found"}}').message.includes('expired'));
});
test('native failure removes partial bytes and preserves a safe phase/code for diagnostics', async () => {
  const h = harness();
  h.state.error = Object.assign(new Error('SECRET_FILENAME_TOKEN'), { code: 'ERR_FILESYSTEM_CANNOT_WRITE' });
  await assert.rejects(h.api.nativeExportDownload(h.url, h.getToken, h.owns), /device storage/);
  assert.equal(h.state.files.size, 0);
  assert.deepEqual(h.state.diagnostics.at(-1), { phase: 'native_download', code: 'ERR_FILESYSTEM_CANNOT_WRITE' });
});
test('zero-byte output and account changes are never handed to the save/share destination', async () => {
  const h = harness(); h.state.zeroBytes = true;
  await assert.rejects(h.api.nativeExportDownload(h.url, h.getToken, h.owns), /device storage/);
  assert.equal(h.state.files.size, 0);
  h.state.owner = false;
  await assert.rejects(h.api.nativeExportDownload(h.url, h.getToken, h.owns), /account changed/);
});
test('multilingual display names are bounded by UTF-8 bytes, not UTF-16 length', async () => {
  const h = harness();
  const file = await h.api.nativeExportDownload(h.url, h.getToken, h.owns, 'संस्कृतम्'.repeat(60) + '.mp4');
  assert.ok(Buffer.byteLength(file.uri.split('/').at(-1)) < 255);
  assert.ok(file.uri.endsWith('.mp4'));
});
