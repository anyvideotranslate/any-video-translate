import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { exportIdentity } from '../lib/outputFormat.ts';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const source = await readFile(new URL('../lib/translationExport.ts', import.meta.url), 'utf8');
const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;

function harness(os = 'ios') {
  const state = { downloads: 0, copies: 0, sheets: 0, deletions: 0, saved: 0, owner: true, cached: false, cancel: false, failDownload: false, failCopy: false };
  class NativeFile {
    constructor(_folder, name) { state.lastName=name; this.uri = `file:///cache/${name}`; }
    get exists() { return state.cached; }
    static async downloadFileAsync(_url, _destination, { headers }) {
      assert.equal(headers.Authorization, 'Bearer test-token');
      state.downloads++;
      state.cached = true;
      if (state.failDownload) throw new Error('interrupted');
    }
    async delete() { state.deletions++; state.cached = false; }
    async copy(folder, options) {
      assert.equal(folder.uri, 'content://selected-folder');
      assert.equal(options.overwrite, false);
      if (state.failCopy) throw new Error('cannot write');
      await Promise.resolve();
      state.copies++;
    }
  }
  class Directory {
    constructor() {}
    create() {}
    static async pickDirectoryAsync() {
      if(state.cancel)throw {code:'ERR_PICKER_CANCELLED'};
      return {uri:'content://selected-folder'};
    }
  }
  const sharing = {
    isAvailableAsync: async () => true,
    shareAsync: async (_uri, options) => {
      assert.equal(options.dialogTitle, 'Share translated file');
      assert.equal(options.mimeType, state.expectedMime??'video/mp4');
      state.sheets++;
    },
  };
  const modules = {
    'expo-file-system': {
      File: NativeFile, Paths: { cache: 'cache' },
      Directory,
    },
    'expo-sharing': sharing,
    'react-native': { Platform: { OS: os } },
    './resilientRequest': { fetchWithRetry: async () => {
      state.webFetch = (state.webFetch ?? 0) + 1;
      return { ok: true, blob: async () => new Blob(['sample'], { type: 'video/mp4' }) };
    } },
    '@/lib/auth': { bearerHeaders: async getToken => ({ Authorization: `Bearer ${await getToken()}` }) },
    '@/lib/downloadTranslation': {
      downloadName: (source,_id,language,format) => exportIdentity(source,language??'translated',format).name,
      downloadTranslation: async () => { state.saved++; return 'Your browser download has started.'; },
    },
    '@/lib/translation': { messageFromResponse: () => null },
    '@/lib/exportAccess': {
      SERVER_UNREACHABLE: "Can't reach the server. Check your connection and try again.",
      exportHttpError: () => new Error('Download failed'),
      freshExportAccess: async (url, getToken, owns) => {
        const token = await getToken();
        if (!owns()) throw new Error('Your account changed before the file could be exported.');
        return { url, headers: { Authorization: `Bearer ${token}` } };
      },
    },
    '@/lib/nativeExportDownload': {
      nativeExportDownload: async (_url, getToken, owns, name) => {
        await getToken();
        if (!owns()) throw new Error('Your account changed before the file could be exported.');
        const file = new NativeFile(null, name);
        state.downloads++;
        state.cached = true;
        if (state.failDownload) {
          await file.delete();
          throw new Error("Can't reach the server. Check your connection and try again.");
        }
        return file;
      },
    },
    '@/lib/outputFormat': {exportIdentity},
    '@/lib/mediaStoreSave': {
      mediaStoreSave: async (uri, name, mime) => {
        assert.match(uri, /^file:/);
        if (state.failCopy) throw new Error('Could not save the file');
        state.saved++;
        state.nativeSavedName = name;
        return mime.startsWith('video/') ? 'Saved to Gallery' : 'Saved to Downloads';
      },
    },
  };
  const navigator = {};
  const exports = {};
  runInNewContext(code, {
    exports, require: name => {
      if (!modules[name]) throw new Error(`Unexpected dependency ${name}`);
      return modules[name];
    },
    navigator, File, Blob, fetch: async () => {
      state.webFetch = (state.webFetch ?? 0) + 1;
      return { ok: true, blob: async () => new Blob(['sample'], { type: 'video/mp4' }) };
    },
  });
  return {
    api: exports, state, navigator,
    request: { resultUrl: '/result', sourceName: 'sample.mp4', jobId: 'test-job', getToken: async () => 'test-token', shouldContinue: () => state.owner },
  };
}

{
  const {api,state,request}=harness('android');
  assert.equal(await api.saveTranslatedFile(request),'Saved to Gallery');
  assert.equal(state.downloads,1);
  assert.equal(state.saved,1);
  assert.equal(state.copies,0,'Android never opens a destination picker');
  assert.equal(state.sheets,0,'Android Download never opens a share sheet');
  assert.equal(state.nativeSavedName,'sample (translated).mp4');
  await api.shareTranslatedFile(request);
  assert.equal(state.sheets,1,'Share remains separate');
}
{
  const {api,state,request}=harness('android');
  state.failCopy=true;
  await assert.rejects(api.saveTranslatedFile(request),/Could not save/);
  assert.equal(state.saved,0,'No success before native write completion');
  assert.equal(state.sheets,0,'No silent fallback to sharing');
}
{
  const {api,state,request}=harness('android');
  request.sourceName='voice.m4a';request.format={audio_only:true,output_extension:'m4a'};
  assert.equal(await api.saveTranslatedFile(request),'Saved to Downloads');
  assert.equal(state.sheets,0);
}

{
  const { api, state, request } = harness();
  assert.match(await api.saveTranslatedFile(request), /^Saved /);
  assert.equal(state.copies, 1, 'Save must await copying to the selected external folder');
  assert.equal(state.sheets, 0, 'Save must not merely open the Share sheet');
  assert.match(await api.shareTranslatedFile(request), /sharing sheet was opened/);
  assert.equal(state.sheets, 1);
  assert.equal(state.downloads, 2, 'each native Download/Share tap requests a fresh authenticated file');
}
{
  const { api, state, request } = harness();
  state.cancel = true;
  assert.match(await api.saveTranslatedFile(request), /Save cancelled/);
  assert.equal(state.downloads, 0);
  assert.equal(state.copies, 0);
}
{
  const { api, state, request } = harness();
  state.failCopy = true;
  await assert.rejects(api.saveTranslatedFile(request), /Could not save/);
  assert.equal(state.copies, 0);
  state.failCopy = false;
  await api.saveTranslatedFile(request);
  assert.equal(state.copies, 1, 'retry remains available');
}
{
  const { api, state, request } = harness();
  state.failDownload = true;
  await assert.rejects(api.shareTranslatedFile(request), /Can't reach the server/);
  assert.equal(state.deletions, 1, 'remove incomplete private downloads');
  assert.equal(state.sheets, 0);
}
{
  const { api, state, request } = harness();
  state.owner = false;
  await assert.rejects(api.saveTranslatedFile(request), /account changed/);
  await assert.rejects(api.shareTranslatedFile(request), /account changed/);
  assert.equal(state.downloads + state.copies + state.sheets, 0);
}
{
  const { api, state, request } = harness();
  request.getToken = async () => { state.owner = false; return 'test-token'; };
  await assert.rejects(api.shareTranslatedFile(request), /account changed/);
  assert.equal(state.downloads, 0);
}
{
  const { api, state, request, navigator } = harness('web');
  await api.saveTranslatedFile(request);
  assert.equal(state.saved, 1);
  await assert.rejects(api.shareTranslatedFile(request), /not supported/);
  const blob = new Blob(['sample'], { type: 'video/mp4' });
   navigator.canShare = data => data.files[0].name === 'sample (translated).mp4';
  navigator.share = async data => {
    assert.equal(data.files[0].type, 'video/mp4');
    assert.equal(await data.files[0].text(), 'sample');
    assert.equal(data.url, undefined, 'share the file, not a private authenticated URL');
  };
  assert.match(await api.shareTranslatedFile({ ...request, webBlob: blob }), /handed/);
  navigator.share = async () => { throw { name: 'AbortError' }; };
  assert.match(await api.shareTranslatedFile({ ...request, webBlob: blob }), /Share cancelled/);
}
{
  const { api, state, request, navigator } = harness('web');
  let prepared;
  navigator.canShare = () => true;
  navigator.share = async () => { throw { name: 'NotAllowedError' }; };
  await assert.rejects(api.shareTranslatedFile({
    ...request,
    onWebBlobReady: blob => { prepared = blob; },
  }), /Could not open sharing/);
  assert.equal(state.webFetch, 1);
  assert.ok(prepared, 'retain prepared media if a slow download outlasts the browser gesture');
  navigator.share = async () => {};
  await api.shareTranslatedFile({ ...request, webBlob: prepared });
  assert.equal(state.webFetch, 1, 'the second tap must not download again and lose its gesture again');
}
console.log('Save/Share export checks passed: distinct destinations, cancellation, prepared-file retries, owner guards, partial cleanup and web file sharing.');

for(const extension of ['m4a','mp3','wav','ogg','opus']){
  const type={m4a:'audio/mp4',mp3:'audio/mpeg',wav:'audio/wav',ogg:'audio/ogg',opus:'audio/ogg'}[extension];
  const format={audio_only:true,output_extension:extension,output_mime:type,download_name:`WhatsApp voice note (Tamil).${extension}`};
  const {api,state,request}=harness();state.expectedMime=type;
  await api.shareTranslatedFile({...request,languageName:'Tamil',format});
  assert.equal(state.lastName,format.download_name);
  const web=harness('web');
  web.navigator.canShare=()=>true;
  web.navigator.share=async data=>{
    assert.equal(data.files[0].name,format.download_name);
    assert.equal(data.files[0].type,type);
  };
  await web.api.shareTranslatedFile({...web.request,languageName:'Tamil',format,webBlob:new Blob(['original-format'])});
}
console.log('Audio export checks passed: M4A, MP3, WAV, OGG/Opus names and MIME types on native and web Share.');