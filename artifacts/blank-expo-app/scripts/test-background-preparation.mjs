// usePreparation with a minimal hooks runtime: upload on pick, progress, stale owner/removal cleanup, manual source requote.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
const ts = createRequire(import.meta.url)('typescript');
const load = async (file, deps = {}) => {
  const code = ts.transpileModule(await readFile(new URL(file, import.meta.url), 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  const exports = {};
  new Function('require', 'exports', code)(name => { if (!(name in deps)) throw Error(`Unstubbed ${name}`); return deps[name]; }, exports);
  return exports;
};
const key = await load('../lib/preparationKey.ts');
const flow = await load('../lib/preparationFlow.ts');
const ready = await import('../lib/quoteReadiness.ts');
const flush = async () => { for (let n = 0; n < 20; n++) await new Promise(r => setTimeout(r, 0)); };
const defer = () => { let resolve, reject; const p = new Promise((a, b) => { resolve = a; reject = b; }); return { p, resolve, reject }; };

function miniReact() {
  let hooks = [], i = 0, pending = false, run;
  const same = (a, b) => a && b && a.length === b.length && a.every((x, k) => Object.is(x, b[k]));
  const queue = [];
  const R = {
    useState(init) { const k = i++; if (!(k in hooks)) hooks[k] = { v: typeof init === 'function' ? init() : init };
      const h = hooks[k]; return [h.v, v => { const n = typeof v === 'function' ? v(h.v) : v; if (!Object.is(n, h.v)) { h.v = n; schedule(); } }]; },
    useRef(v) { const k = i++; if (!(k in hooks)) hooks[k] = { current: v }; return hooks[k]; },
    useMemo(f, deps) { const k = i++; const h = hooks[k]; if (h && same(h.deps, deps)) return h.v; hooks[k] = { v: f(), deps }; return hooks[k].v; },
    useCallback(f, deps) { return R.useMemo(() => f, deps); },
    useEffect(f, deps) { const k = i++; const h = hooks[k]; if (h && same(h.deps, deps)) return;
      hooks[k] = { deps, cleanup: h?.cleanup }; queue.push(() => { hooks[k].cleanup?.(); hooks[k].cleanup = f() || undefined; }); },
  };
  const schedule = () => { if (pending) return; pending = true; queueMicrotask(() => { pending = false; run?.(); }); };
  return { R, mount(fn) { let out; run = () => { i = 0; out = fn(); const q = queue.splice(0); q.forEach(e => e()); }; run(); return { get: () => out, rerender: run,
    unmount() { hooks.forEach(h => h?.cleanup?.()); run = null; } }; } };
}

async function rig() {
  const calls = { create: [], recover: [], deleted: [], cancels: 0 };
  const api = {
    createPreview: (media, sel, h, onCancel, _r, onProgress) => {
      const d = defer(); calls.create.push({ media, sel, d, onProgress });
      onCancel(() => { calls.cancels++; d.reject(Object.assign(new Error('Stopped.'), { name: 'AbortError' })); });
      return d.p;
    },
    recoverPreview: async (prior, media, sel) => { calls.recover.push(sel);
      return { previewId: prior.previewId, key: key.selectionKey(sel), quote: { ...prior.quote, target_lang: sel.target, source_lang: sel.source, requires_source_confirmation: false, can_translate: true, multiplier: 2, minutes: 122 } }; },
    deletePreview: id => calls.deleted.push(id),
    heartbeatPreview: async () => ({}), pendingPreparations: async () => [], cancelPendingPreparations: async () => {},
    selectionKey: key.selectionKey,
  };
  const { R, mount } = miniReact();
  const mod = await load('../hooks/usePreparation.ts', {
    react: R, 'react-native': { AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) } },
    '@/lib/auth': { bearerHeaders: async () => ({ Authorization: 'Bearer g' }) },
    '@/lib/previews': api, '@/lib/preparationFlow': flow, '@/lib/preparationKey': key,
  });
  return { calls, mod, mount };
}
const entry = (id, source = 'auto') => ({ id, languageCode: 'en', sourceLanguage: source, addSubtitles: false, audioMode: 'mute', media: { uri: `file:///${id}`, name: `${id}.mp4` } });
const prepared = (id, sel, quote) => ({ previewId: `P${id}`, key: key.selectionKey(sel), quote: { preparation_complete: true, target_lang: 'en', source_lang: 'auto', detected_language: 'fr', can_translate: true, unlimited: false, minutes: 61, multiplier: 1, ...quote } });

test('picking a file starts upload immediately, reports progress, and never needs a Check cost tap', async () => {
  const { calls, mod, mount } = await rig();
  const props = { staged: [entry(1)], owner: 'guest:a' };
  const h = mount(() => mod.usePreparation(props.staged, props.owner, async () => null, true));
  await flush();
  assert.equal(calls.create.length, 1, 'upload began on pick');
  calls.create[0].onProgress({ phase: 'uploading', pct: 42 }); await flush();
  assert.equal(ready.progressLabel(h.get().progress), 'Uploading… 42%');
  calls.create[0].onProgress({ phase: 'checking' }); await flush();
  assert.equal(ready.progressLabel(h.get().progress), 'Checking language…');
  calls.create[0].d.resolve(prepared(1, calls.create[0].sel, {})); await flush();
  assert.equal(h.get().allPrepared, true);
  assert.equal(h.get().progress, null);
  assert.equal(calls.create.length, 1, 'no second upload');
  h.unmount();
});

test('owner switch mid-upload cancels and keeps nothing for the new owner', async () => {
  const { calls, mod, mount } = await rig();
  const props = { staged: [entry(1)], owner: 'guest:a' };
  const h = mount(() => mod.usePreparation(props.staged, props.owner, async () => null, true));
  await flush();
  props.owner = 'user:b'; h.rerender(); await flush();
  assert.equal(calls.cancels >= 1, true, 'stale upload cancelled');
  assert.deepEqual(h.get().prepared, {});
  h.unmount();
});

test('selection changed during preparation is re-quoted when the old quote arrives', async () => {
  const { calls, mod, mount } = await rig();
  const props = { staged: [entry(1)], owner: 'guest:a' };
  const h = mount(() => mod.usePreparation(props.staged, props.owner, async () => null, true));
  await flush();
  props.staged = [{ ...entry(1), languageCode: 'ta', subtitlesOnly: true, addSubtitles: true }];
  h.rerender(); await flush();
  calls.create[0].d.resolve(prepared(1, calls.create[0].sel, { detected_language: 'en' }));
  await flush();
  assert.equal(calls.create.length, 1, 'reuse the upload, never start a second one');
  assert.equal(calls.recover.length, 1, 'arrival of the old quote triggers the missing re-quote');
  assert.equal(h.get().allPrepared, true);
  assert.equal(h.get().checking, false);
  assert.equal(h.get().requoting, false);
  assert.equal(ready.quoteReady(h.get().prepared[1].quote, 'ta', 'auto'), true);
  h.unmount();
});

test('removing a prepared entry deletes its staged copy', async () => {
  const { calls, mod, mount } = await rig();
  const props = { staged: [entry(1)], owner: 'guest:a' };
  const h = mount(() => mod.usePreparation(props.staged, props.owner, async () => null, true));
  await flush();
  calls.create[0].d.resolve(prepared(1, calls.create[0].sel, {})); await flush();
  props.staged = []; h.rerender(); await flush();
  assert.deepEqual(calls.deleted, ['P1']);
  h.unmount();
});

test('unclear detection blocks Translate; explicit source requotes via /quote and enables it', async () => {
  const { calls, mod, mount } = await rig();
  const props = { staged: [entry(1)], owner: 'guest:a' };
  const h = mount(() => mod.usePreparation(props.staged, props.owner, async () => null, true));
  await flush();
  // Real Hinglish case: detector finished without a confident language.
  calls.create[0].d.resolve(prepared(1, calls.create[0].sel, { detected_language: null, requires_source_confirmation: true, can_translate: false }));
  await flush();
  const q = h.get().prepared[1].quote;
  assert.equal(ready.needsSourceChoice(q, 'auto'), true);
  assert.equal(ready.quoteReady(q, 'en', 'auto'), false);
  assert.equal('confidence' in q || 'n_samples' in q, false);
  props.staged = [entry(1, 'hi')]; h.rerender(); await flush();
  assert.equal(calls.recover.length, 1, 'requoted, not re-uploaded');
  assert.equal(calls.recover[0].source, 'hi');
  assert.equal(calls.create.length, 1);
  const next = h.get().prepared[1].quote;
  assert.equal(ready.quoteReady(next, 'en', 'hi'), true);
  h.unmount();
});
