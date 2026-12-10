// Browser regression and screenshots with isolated job/auth fixtures.
// Never submits translations or calls paid providers.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';

const ts = createRequire(import.meta.url)('typescript');
const controller = ts.transpileModule(await fs.readFile(new URL('../components/TranslationQueueItem.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
const chrome = spawn('chromium', ['--headless', '--no-sandbox', '--disable-gpu', '--remote-debugging-port=9222', '--user-data-dir=/tmp/avt-library-review', 'about:blank'], { stdio: 'ignore' });
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
let ws;

function mountFixture(controller) {
  const all = Array.from(__r.getModules().values()).map(m => m.publicModule?.exports).filter(Boolean);
  const R = all.find(e => e.createElement && e.useState);
  const D = all.find(e => e.createRoot);
  const RN = all.find(e => e.View && e.Pressable && e.StyleSheet);
  const S = all.find(e => e.C?.paper && e.F?.display);
  const SVG = all.find(e => e.Svg && e.Path && e.Rect);
  const H = all.find(e => e.LibraryHeader);
  const E = all.find(e => e.LibraryEmptyState);
  const CARD = all.find(e => e.LibraryQueueCard);
  const L = all.find(e => e.matchesLibraryFilter && e.readyTimeLabel);
  const P = all.find(e => e.ProgressPanel && e.progressStage);
  const T = all.find(e => e.AppTabBar);
  const SA = all.find(e => e.SafeAreaProvider && e.useSafeAreaInsets);
  const LANG = all.find(e => Array.isArray(e.LANGUAGES));
  for (const [k, v] of Object.entries({ R, D, RN, S, SVG, H, E, CARD, L, P, T, SA, LANG })) if (!v) throw Error(`Missing ${k}`);
  window.__libraryChecks = { begin: 0, resume: 0, cancel: 0, watch: 0, download: 0, share: 0 };
  let filter = 'all', tab = 'Library', phase = 'progress', user = 'fixture-user';
  const entries = [
    { id: 1, ready: true, media: { uri: 'file:///sample', name: 'Lecture_week4.mp4', mimeType: 'video/mp4', sizeBytes: 10 }, languageCode: 'en-IN', audioMode: 'overlay' },
    { id: 2, jobId: 'fixture-result-2', media: { uri: 'file:///sample', name: 'Amma_birthday.mp4', mimeType: 'video/mp4', sizeBytes: 10 }, languageCode: 'en-IN', audioMode: 'overlay' },
    { id: 3, jobId: 'fixture-result-3', media: { uri: 'file:///sample', name: 'Voice note from Appa', mimeType: 'audio/mp4', sizeBytes: 10 }, languageCode: 'en-IN', audioMode: 'overlay' },
  ];
  const begin = async () => window.__libraryChecks.begin++;
  const resume = async () => window.__libraryChecks.resume++;
  const cancel = async () => window.__libraryChecks.cancel++;
  const getToken = async () => 'fixture-token';
  const mods = {
    'react': R, 'react/jsx-runtime': all.find(e => e.jsx && e.jsxs), 'react-native': RN,
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) },
    'react-native-svg': { ...SVG, default: SVG.Svg },
    '@clerk/expo': { useAuth: () => ({ userId: user, getToken }) },
    '@/constants/translationStyles': S, '@/components/TranslationPanels': P,
    '@/languages': LANG, '@/lib/translation': { apiBase: () => '/fixture' },
    '@/lib/downloadTranslation': { downloadTranslation: async () => { window.__libraryChecks.download++; return 'Fixture export callback'; } },
    '@/lib/translationExport': { shareTranslatedFile: async request => {
      if (!request.shouldContinue()) throw Error('Fixture owner changed');
      if (!request.resultUrl.endsWith('/fixture-result-2/result')) throw Error('Wrong file shared');
      window.__libraryChecks.share++;
      await new Promise(resolve => { window.__finishLibraryShare = resolve; });
      return 'Fixture sharing callback';
    } },
    '@/lib/auth': { useStableTokenGetter: () => getToken },
    '@/components/library/LibraryQueueCard': CARD, '@/lib/library': L,
    '@/hooks/useTranslationJob': {
      useTranslationJob: (_language, _audio, _queue, jobId) => ({
        screen: jobId || phase === 'result'
          ? { step: 'result', jobId: jobId || 'fixture-result-1', expiresAt: Date.now() / 1000 + 24 * 60 }
          : { step: 'progress', jobId: 'fixture-progress', status: { stage: 'translating', progress: .55 } },
        message: null, uploadFraction: 0,
        beginTranslation: begin, resumeTranslation: resume, cancelTranslation: cancel,
      }),
    },
  };
  const out = {};
  new Function('require', 'exports', controller)(name => {
    if (!mods[name]) throw Error(`Unexpected ${name}`);
    return mods[name];
  }, out);
  const el = document.createElement('div');
  el.id = 'library-review';
  el.style.cssText = 'position:fixed;inset:0;z-index:9999;display:flex;flex-direction:column;background:#FAF6F0';
  document.body.appendChild(el);
  const root = D.createRoot(el);
  const noop = () => {};
  const onWatch = () => window.__libraryChecks.watch++;
  function render() {
    const ready = phase === 'result' ? 3 : 2;
    const count = filter === 'all' ? 3 : filter === 'ready' ? ready : 3 - ready;
    root.render(R.createElement(SA.SafeAreaProvider, {
      initialMetrics: { frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } },
    }, R.createElement(RN.View, { style: { flex: 1, backgroundColor: S.C.paper } },
      R.createElement(RN.ScrollView, { style: { flex: 1 }, contentContainerStyle: { paddingBottom: 16 } },
        R.createElement(H.LibraryHeader, { filter, onFilterChange: value => { filter = value; render(); }, showListTitle: count > 0 }),
        R.createElement(RN.View, { style: { paddingHorizontal: 16, paddingTop: 14, display: tab === 'Library' ? 'flex' : 'none' } },
          ...entries.map(entry => R.createElement(out.TranslationQueueItem, {
            key: entry.id, entry, ownerKey: 'user:fixture-user', libraryFilter: filter,
            onLibraryStatus: noop, onAccepted: noop, onRemove: noop, focused: false,
            onFocus: onWatch, onBack: noop, onTranslateAnother: noop,
          })),
          count === 0 ? R.createElement(E.LibraryEmptyState, {
            hasFiles: true, filter, onShowAll: () => { filter = 'all'; render(); }, onTranslate: noop,
          }) : null)),
      R.createElement(T.AppTabBar, { active: tab, onChange: value => { tab = value; render(); } }))));
  }
  window.__renderLibrary = render;
  window.__libraryResult = () => { phase = 'result'; render(); };
  window.__librarySwitchUser = () => { user = 'other-fixture-user'; render(); };
  render();
  return 'Actual controller/card mounted with isolated fixtures; no paid provider requests.';
}

try {
  let tabs;
  for (let i = 0; i < 40; i++) {
    try { tabs = await (await fetch('http://127.0.0.1:9222/json')).json(); break; } catch { await wait(250); }
  }
  assert.ok(tabs, 'Chromium must expose its debug port');
  ws = new WebSocket(tabs.find(t => t.type === 'page').webSocketDebuggerUrl);
  await new Promise(resolve => ws.onopen = resolve);
  let id = 0;
  const pending = new Map();
  ws.onmessage = event => {
    const message = JSON.parse(event.data);
    if (message.id) {
      const p = pending.get(message.id);
      pending.delete(message.id);
      message.error ? p.reject(message.error) : p.resolve(message.result);
    }
  };
  const cmd = (method, params = {}) => new Promise((resolve, reject) => {
    const n = ++id; pending.set(n, { resolve, reject }); ws.send(JSON.stringify({ id: n, method, params }));
  });
  const ev = async expression => {
    const r = await cmd('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw Error(JSON.stringify(r.exceptionDetails));
    return r.result.value;
  };
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  const url = process.env.REPLIT_EXPO_DEV_DOMAIN ? `https://${process.env.REPLIT_EXPO_DEV_DOMAIN}` : process.env.LIBRARY_REVIEW_URL;
  assert.ok(url, 'Set LIBRARY_REVIEW_URL or run inside the Expo workspace');
  await cmd('Page.navigate', { url });
  let ready = false;
  for (let i = 0; i < 80; i++) {
    ready = await ev(`!!document.querySelector('[data-testid="tab-library"]')`);
    if (ready) break;
    await wait(500);
  }
  assert.ok(ready, 'App must finish loading');
  const shot = async name => {
    const { data } = await cmd('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    await fs.writeFile(`screenshots/${name}.png`, Buffer.from(data, 'base64'));
  };
  await ev(`document.querySelector('[data-testid="tab-library"]').click()`);
  await wait(200);
  assert.ok(await ev(`!!document.querySelector('[data-testid="library-empty"]')`));
  await shot('library-empty-review');
  await ev(`document.querySelector('[data-testid="library-go-translate"]').click()`);
  await wait(100);
  assert.ok(await ev(`!!document.querySelector('[data-testid="choose-media"]')`));
  console.log(await ev(`(${mountFixture.toString()})(${JSON.stringify(controller)})`));
  await wait(200); await ev('__renderLibrary()'); await wait(100);
  for (const [width, height, name] of [[390, 844, 'library-phone-review'], [320, 568, 'library-small-review']]) {
    await cmd('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: true });
    await wait(150);
    assert.equal(await ev(`document.querySelector('#library-review').scrollWidth>${width}`), false, 'No horizontal overflow');
    await shot(name);
  }
  const visible = () => ev(`Array.from(document.querySelectorAll('#library-review [data-testid^="queue-item-"]')).filter(e=>e.getClientRects().length>0).length`);
  const click = async testId => { await ev(`document.querySelector('#library-review [data-testid="${testId}"]').click()`); await wait(100); };
  assert.equal(await ev(`document.querySelector('#library-review [data-testid="share-queue-item-1"]').getAttribute('aria-disabled')`), 'true', 'Processing rows cannot share');
  await click('library-filter-ready'); assert.equal(await visible(), 2);
  await click('library-filter-in-progress'); assert.equal(await visible(), 1);
  await ev('__libraryResult()'); await wait(100); assert.equal(await visible(), 0);
  await click('library-show-all');
  await click('tab-credits'); await click('tab-library');
  await click('watch-queue-item-2'); await click('download-queue-item-2');
  await click('share-queue-item-2');
  for (const action of ['download', 'share']) {
    assert.equal(await ev(`document.querySelector('#library-review [data-testid="${action}-queue-item-2"]').getAttribute('aria-disabled')`), 'true', 'Serialize exports');
  }
  await click('share-queue-item-2'); await click('download-queue-item-2');
  await ev('__finishLibraryShare()'); await wait(100);
  assert.notEqual(await ev(`document.querySelector('#library-review [data-testid="share-queue-item-2"]').getAttribute('aria-disabled')`), 'true', 'Sharing can be retried');
  const checks = await ev('__libraryChecks');
  assert.deepEqual(checks, { begin: 1, resume: 2, cancel: 0, watch: 1, download: 1, share: 1 }, 'Filtering and tabs must not remount job controllers or duplicate exports');
  await ev('__librarySwitchUser()'); await wait(100); await click('download-queue-item-2');
  assert.equal(await ev('__libraryChecks.download'), 1, 'Keep the export owner guard');
  await click('share-queue-item-2');
  assert.equal(await ev('__libraryChecks.share'), 1, 'Keep the sharing owner guard');
  console.log('Passed: live filters, stable controllers, watch/download/share bindings, export serialization and owner guards.', checks);
} finally {
  ws?.close();
  chrome.kill('SIGTERM');
}