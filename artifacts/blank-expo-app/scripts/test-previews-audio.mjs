// Exercise the actual Expo network orchestration with isolated transport/native stubs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { probeTracks } from '../lib/mediaTracks.ts';
const ts = createRequire(import.meta.url)('typescript');
const diagnostic = { beginTranslationRequest: () => null, finishTranslationRequest() {}, failTranslationRequest() {} };
const resilient = await import('../lib/resilientRequest.ts');
const load = async (file, deps = {}) => {
  const code = ts.transpileModule(await readFile(new URL(file, import.meta.url), 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  const exports = {};
  deps = { '@/lib/translationDiagnostics': diagnostic, './resilientRequest': resilient, ...deps };
  new Function('require', 'exports', code)(name => {
    if (!(name in deps)) throw Error(`Unstubbed ${name}`);
    return deps[name];
  }, exports);
  return exports;
};
const key = await load('../lib/preparationKey.ts');
const deadline = await load('../lib/requestDeadline.ts');
test('only an explicit missing-preparation response permits re-upload; never an unexplained 404', async () => {
  const api = await load('../lib/previews.ts', {
    'expo-file-system': {}, 'react-native': {}, '@/lib/preparationFlow': {},
    '@/lib/preparationKey': key, '@/lib/translation': {}, '@/lib/requestDeadline': deadline,
  });
  for (const body of ['<html>Not Found</html>', '', '{"detail":"Not Found"}', '{"error":"gone"}']) {
    assert.equal(api.isMissingPreparationResponse(404, body), false);
  }
  assert.equal(api.isMissingPreparationResponse(404,
    '{"detail":"Prepared file expired. Please check its language and cost again."}'), true);
  assert.equal(api.isMissingPreparationResponse(410,
    '{"detail":"This preparation was replaced or expired. Upload the file again."}'), true);
  assert.equal(api.isMissingPreparationResponse(503, '{"detail":"Prepared file expired."}'), false);
});

test('Expo probe reads the real required media containers by bytes', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'expo-audio-tracks-'));
  try {
    for (const [name, codec, video, audio] of [
      ['voice.m4a', 'aac', false, true], ['voice.mp3', 'libmp3lame', false, true],
      ['whatsapp.opus', 'libopus', false, true], ['audio-only.mp4', 'aac', false, true],
      ['video.mp4', 'aac', true, true], ['silent.mp4', null, true, false],
    ]) {
      const args = ['-v', 'error'];
      if (video) args.push('-f', 'lavfi', '-i', 'color=s=32x32:d=0.3');
      if (audio) args.push('-f', 'lavfi', '-i', 'sine=duration=0.3', '-c:a', codec);
      if (video) args.push('-c:v', 'libx264', '-shortest');
      const file = path.join(dir, name);
      execFileSync('ffmpeg', [...args, file]);
      const bytes = await readFile(file);
      const result = await probeTracks({ size: bytes.length, read: async (o, n) => bytes.subarray(o, o + n) });
      assert.equal(result?.hasVideo, video, name);
      assert.equal(result?.hasAudio, audio, name);
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
});

for (const platform of ['web', 'android']) {
  test(`${platform}: stage-only flags strip subtitles before prepare; safe cancellation and valid IDs`, async () => {
    const calls = [];
    let flags = { has_video: false, has_audio: true };
    let canceller;
    let nativeFields;
    let nativeUploads=0;
    const staged = () => ({ preview_id: 'a'.repeat(32), ...flags });
    const previous = globalThis.fetch;
    const progress = [];
    // Web staging uses XHR for upload progress; route it through the same fetch fixture.
    globalThis.XMLHttpRequest = class {
      upload = {};
      open(method, url) { this.method = method; this.url = url; }
      setRequestHeader() {}
      abort() { this.onabort?.(); }
      send(body) {
        this.upload.onprogress?.({ lengthComputable: true, loaded: 3, total: 4 });
        void globalThis.fetch(this.url, { method: this.method, body }).then(async r => {
          this.status = r.status; this.responseText = await r.text(); this.onload?.();
        }, () => this.onerror?.());
      }
    };
    globalThis.fetch = async (url, init) => {
      calls.push({ url, init });
      if (url.endsWith('/previews')) {
        assert.equal(init.body.get('stage_only'), 'true');
        assert.match(init.body.get('preparation_id'), /^[a-f0-9]{32}$/);
        assert.equal(init.body.get('add_subtitles'), null);
        return new Response(JSON.stringify(staged()));
      }
      if (url.endsWith('/prepare')) return new Response(JSON.stringify({ ...flags, minutes: 5 }));
      return new Response('{}');
    };
    class NativeFile {
      exists = true;
      createUploadTask(_url, opts) {
        nativeUploads++;
        assert.equal(opts.httpMethod,'POST');
        nativeFields = opts.parameters;
        opts.onProgress?.({ bytesSent: 3, totalBytes: 4 });
        return { uploadAsync: async () => ({ status: 200, body: JSON.stringify(staged()) }),
          cancel: async () => {}, release() {} };
      }
    }
    try {
      const api = await load('../lib/previews.ts', {
        'expo-file-system': { File: NativeFile, UploadType: { MULTIPART: 1 } },
        'react-native': { Platform: { OS: platform } },
        '@/lib/preparationFlow': { capacityMessage: (_s, text) => text },
      '@/lib/preparationKey': key, '@/lib/requestDeadline': deadline,
        '@/lib/translation': { apiBase: () => '/fixture', messageFromResponse: body => {
          try { return JSON.parse(body).detail ?? null; } catch { return null; }
        } },
      });
      const selection = { target: 'en', source: 'auto', audioMode: 'overlay', addSubtitles: true,
        subtitlesOnly: false, originalAudioPercent: 20 };
      const media = { uri: 'file:///fixture', name: 'unknown.mp4', webFile: new Blob(['fixture']) };
      const result = await api.createPreview(media, selection, {}, c => { canceller = c; }, true, p => progress.push(p));
      assert.deepEqual(progress, [{ phase: 'uploading', pct: 75 }, { phase: 'checking' }], 'Uploading X% then Checking language');
      const prepare = calls.find(c => c.url.endsWith('/prepare'));
      const body = JSON.parse(prepare.init.body);
      assert.equal(body.add_subtitles, undefined);
      assert.equal(body.subtitles_only, undefined);
      assert.equal(body.original_audio_percent, 20);
      assert.equal(result.quote.has_video, false);
      assert.equal(result.key, key.selectionKey(key.normalizeForTracks(selection, flags)));
      if (platform === 'android') {
        assert.equal(nativeFields.stage_only, 'true');
        assert.match(nativeFields.preparation_id, /^[a-f0-9]{32}$/);
      }
      canceller();
      assert.equal(calls.some(c => c.url.endsWith(`/previews/${'a'.repeat(32)}`) && c.init.method === 'DELETE'), true,
        'cancellation deletes the owned preparation even after the HTTP response has already completed');
      // Server confirms video: it restores the full subtitle body even if the
      // filename says audio, without reusing the preceding audio classification.
      flags = { has_video: true, has_audio: true };
      calls.length = 0;
      await api.createPreview(media, selection, {}, () => {});
      assert.equal(JSON.parse(calls.find(c => c.url.endsWith('/prepare')).init.body).add_subtitles, true);
      // Lost staged copies recover ONCE, without ever submitting a job.
      const transport=globalThis.fetch;
      let failures=0;
      globalThis.fetch=async(url,init)=>{
        if(url.endsWith('/prepare') && failures++ === 0)
          return {status:404,text:async()=>JSON.stringify({detail:'Prepared file expired. Please check its language and cost again.'})};
        return transport(url,init);
      };
      calls.length=0;
      const uploadsBeforeRecovery=nativeUploads;
      await api.createPreview(media,selection,{},()=>{});
      assert.equal(platform === 'android' ? nativeUploads-uploadsBeforeRecovery :
        calls.filter(c=>c.url.endsWith('/previews')&&c.init.method==='POST').length,2);
      assert.equal(calls.filter(c=>c.url.endsWith('/jobs')).length,0);
      let attempts=0;
      globalThis.fetch=async(url,init)=>{
        if(url.endsWith('/prepare')) {attempts++;return {status:404,text:async()=>'<html>Not found</html>'};}
        return transport(url,init);
      };
      await assert.rejects(api.createPreview(media,selection,{},()=>{}),/Please try again in a moment.*Reference: AVT-/);
      assert.equal(attempts,1,'An unexplained HTML 404 must never trigger an automatic re-upload');
    } finally { globalThis.fetch = previous; }
  });
}
