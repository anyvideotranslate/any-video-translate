// Isolated Expo WEB review (NOT Android native) of the real ConfirmSheet and AppTopBar, injected into the
// running Expo web page. Preparation/requote/credits are stubbed in-page: no auth bypass, no uploads, no jobs, no charges.
// Usage: TRANSLATE_REVIEW_URL=https://<expo-web-url> node scripts/confirm-quote-review.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';

const files = { sheet: '../components/ConfirmSheet.tsx', top: '../components/AppTopBar.tsx', account: '../components/AccountButton.tsx', rate: '../lib/ratePrefix.ts', trial: '../lib/trialLimit.ts', audio:'../components/AudioResultPlayback.tsx', layout:'../components/TranslationResultLayout.tsx' };
async function buildFixture() {
  const ts = createRequire(import.meta.url)('typescript');
  const code = {};
  for (const [k, f] of Object.entries(files)) code[k] = ts.transpileModule(await fs.readFile(new URL(f, import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  return `(${mount.toString()})(${JSON.stringify(code)})`;
}
function mount(code) {
  const all = Array.from(__r.getModules().values()).map(m => m.publicModule?.exports).filter(Boolean);
  const R = all.find(e => e.createElement && e.useState), D = all.find(e => e.createRoot), RN = all.find(e => e.View && e.Pressable && e.StyleSheet);
  const S = all.find(e => e.C?.paper && e.F?.display), SA = all.find(e => e.SafeAreaProvider), SVG = all.find(e => e.Path && e.Circle && e.default);
  const JSX = all.find(e => e.jsx && e.jsxs), BC = all.find(e => e.BrandLogo), LG = all.find(e => Array.isArray(e.LANGUAGES) && Array.isArray(e.AFRICAN_LANGUAGES));
  for (const [n, v] of Object.entries({ R, D, RN, S, SA, SVG, JSX, BC, LG })) if (!v) throw Error(`Missing fixture dependency: ${n}`);
  const h = R.createElement;
  const log = { requotes: [], openMinutes: 0, starts: 0, audioFallback:0 };
  const base = { react: R, 'react/jsx-runtime': JSX, 'react-native': RN, 'react-native-svg': SVG, 'react-native-safe-area-context': SA, '@/constants/translationStyles': S, '@/components/BrandChrome': BC, '@/languages': LG,
    '@/components/CreditsChip': { CreditsChip: ({ onOpenCredits }) => h(RN.Pressable, { testID: 'credits-chip', accessibilityRole: 'button', accessibilityLabel: 'You have 4:36. Open Minutes', onPress: onOpenCredits, style: { minHeight: 36, paddingHorizontal: 12, borderRadius: 18, backgroundColor: S.C.mist, justifyContent: 'center' } }, h(RN.Text, { style: { fontFamily: S.F.bold, color: S.C.ink } }, '4:36')) } };
  const load = (k) => { const exp = {}; new Function('require', 'exports', 'process', '__DEV__', code[k])((n) => { if (n in base) return base[n]; throw Error(`Unexpected fixture dependency: ${n}`); }, exp, { env: {} }, true); return exp; };
  base['@/lib/ratePrefix'] = load('rate'); base['@/lib/trialLimit'] = load('trial'); base['@/components/AccountButton'] = load('account');
  base['expo-audio']={};
  const Audio=load('audio').AudioResultPlayback,Layout=load('layout').TranslationResultLayout;
  const Sheet = load('sheet').ConfirmSheet, Top = load('top').AppTopBar;
  const all2 = [...LG.LANGUAGES, ...LG.AFRICAN_LANGUAGES];
  const ta = all2.find(l => l.code.startsWith('ta')) ?? LG.LANGUAGES[0];
  const yo = all2.find(l => l.code === 'yo') ?? { code: 'yo', name: 'Yoruba', native: 'Yorùbá' };
  const RATE = { auto: 1, en: 1, yo: 4 };
  const q = (src) => ({ minutes: 40 * (RATE[src] ?? 1), multiplier: RATE[src] ?? 1, available: 276, unlimited: false, can_translate: true, detected_language: 'en' });
  const entry = { id: 1, media: { uri: 'fixture://1', name: 'voice-note.opus', mimeType: 'audio/ogg', sizeBytes: 300000 }, languageCode: ta.code, sourceLanguage: 'auto', audioMode: 'mute', addSubtitles: false, ready: false };
  let api = {};
  function Harness() {
    const [audio,setAudio]=R.useState(false);
    api.audio=()=>setAudio(true);
    const [src, setSrc] = R.useState('auto');
    const [prep, setPrep] = R.useState({ previewId: 'p', quote: q('auto'), key: 'auto' });
    const [requoting, setRequoting] = R.useState(false);
    const seq = R.useRef(0);
    // Mirrors usePreparation: a selection change makes the old key stale at once and requotes the prepared copy.
    const pickSource = (code) => { setSrc(code); setRequoting(true); log.requotes.push(code); const my = ++seq.current; setTimeout(() => { if (my !== seq.current) return; setPrep({ previewId: 'p', quote: q(code), key: code }); setRequoting(false); }, 800); };
    api.pickSource = pickSource;
    const allPrepared = prep.key === src;
    if(audio)return h(Layout,{
      audioOnly:true,mediaName:'voice-note.opus',languageName:'Tamil',saving:false,sharing:false,notice:null,
      onBack:()=>setAudio(false),onSave:()=>{},onShare:()=>{},onDelete:()=>{},onTranslateAnother:()=>{},
      feedback:{saved:null,pending:false,submitCount:0,submit:()=>{},error:null},transcript:[],
      video:h(Audio,{source:{uri:'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA='},onUnsupported:()=>{log.audioFallback++;}})});
    return h(RN.View, { style: { flex: 1 } },
      h(Top, { topPad: 8, onOpenMinutes: () => { log.openMinutes++; }, onOpenAccount: () => {}, onSignIn: () => {}, refreshKey: 'fixture' }),
      h(Sheet, { visible: true, entries: [entry], details: { 1: { durationSeconds: 40, sizeBytes: 300000, error: null } }, metadataLoading: false, language: ta,
        sourceCode: src, sourceLanguage: src === 'auto' ? 'Detect automatically' : yo.name, detectedLanguageName: 'English', onPickSource: () => pickSource('yo'),
        prepared: [prep], checking: false, requoting, prepError: null, allPrepared, onCheck: () => {}, onCancelCheck: () => {}, onRetryQuote: () => {},
        audioMode: 'mute', onAudioModeChange: () => {}, subtitlesOnly: false, addSubtitles: false, onAddSubtitlesChange: () => {},
        availableMinutes: 276, unlimited: false, balanceLoading: false, balanceError: null, signedIn: true, onClose: () => {}, onDismiss: () => {}, onPickLanguage: () => {},
        onConfirm: () => { log.starts++; }, onOpenCredits: () => {}, onRetryBalance: () => {} }));
  }
  document.querySelector('#root').style.display = 'none';
  document.querySelector('#quote-review')?.remove();
  const el = document.createElement('div'); el.id = 'quote-review';
  el.style.cssText = 'position:fixed;inset:0;z-index:9999;display:flex;flex-direction:column;background:#FAF6F0;overflow:auto';
  document.body.appendChild(el);
  D.createRoot(el).render(h(SA.SafeAreaProvider, { initialMetrics: { frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } } }, h(Harness)));
  window.__quoteReview = { log, api };
}

const port = 9750 + Math.floor(Math.random() * 90);
const chrome = spawn('chromium', ['--headless=new', '--no-sandbox', '--disable-gpu', `--remote-debugging-port=${port}`, `--user-data-dir=/tmp/avt-confirm-quote-${port}`, 'about:blank'], { stdio: 'ignore' });
const wait = ms => new Promise(r => setTimeout(r, ms));
let ws; const results = [];
try {
  let tabs;
  for (let i = 0; i < 60 && !tabs; i++) { try { tabs = await (await fetch(`http://127.0.0.1:${port}/json`)).json(); } catch { await wait(250); } }
  ws = new WebSocket(tabs.find(t => t.type === 'page').webSocketDebuggerUrl);
  await new Promise(r => { ws.onopen = r; });
  let id = 0; const pending = new Map();
  ws.onmessage = e => { const m = JSON.parse(e.data); if (!m.id) return; const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(m.error) : p.resolve(m.result); };
  const cmd = (method, params = {}) => new Promise((resolve, reject) => { const n = ++id; pending.set(n, { resolve, reject }); ws.send(JSON.stringify({ id: n, method, params })); });
  const ev = async x => { const r = await cmd('Runtime.evaluate', { expression: x, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw Error(JSON.stringify(r.exceptionDetails)); return r.result.value; };
  const until = async (x, w) => { for (let i = 0; i < 1100; i++) { if (await ev(x)) return; await wait(100); } throw Error(`Timed out: ${w ?? x}`); };
  const q = t => `document.querySelector('[data-testid="${t}"]')`;
  const out = new URL('../../../generated-artifacts/quote-selectors-review/', import.meta.url);
  const shot = async name => { const r = await cmd('Page.captureScreenshot', { format: 'png' }); await fs.mkdir(out, { recursive: true }); await fs.writeFile(new URL(`${name}.png`, out), Buffer.from(r.data, 'base64')); };
  const step = async (n, fn) => { try { await fn(); results.push(['ok', n]); } catch (e) { results.push(['FAIL', n, e.message]); } };
  const url = process.env.TRANSLATE_REVIEW_URL || (process.env.REPLIT_EXPO_DEV_DOMAIN ? `https://${process.env.REPLIT_EXPO_DEV_DOMAIN}` : undefined);
  assert.ok(url, 'Set TRANSLATE_REVIEW_URL');
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await cmd('Page.navigate', { url });
  await until(`typeof __r !== 'undefined' && Array.from(__r.getModules().values()).some(m => m.publicModule?.exports?.BrandLogo)`, 'Expo web app loaded');
  await ev(await buildFixture());
  await until(`!!${q('confirm-change-language')}`, 'sheet mounted');
  await step('header balance chip opens Minutes', async () => {
    await ev(`${q('credits-chip')}.click()`);
    assert.equal(await ev(`__quoteReview.log.openMinutes`), 1);
  });
  await step('default shows Detected - English and correction link, no From/To; link reveals From/To; 1x price has no prefix', async () => {
    assert.equal(await ev(`!!${q('confirm-pair-from')} || !!${q('confirm-pair-to')} || !!${q('confirm-change-selection')}`), false);
    assert.equal(await ev(`${q('confirm-detected-language')}.innerText.trim()`), 'Detected - English');
    assert.equal(await ev(`${q('confirm-change-language')}.innerText.trim()`), 'Change language if not correct');
    await ev(`${q('confirm-change-language')}.click()`);
    await until(`!!${q('confirm-pair-from')}`, 'correction selectors');
    assert.match(await ev(`${q('confirm-pair-from')}.innerText`), /From:\s*English \(detected\)/);
    assert.match(await ev(`${q('confirm-pair-to')}.innerText`), /To:\s*Tamil/);
    assert.equal(await ev(`${q('confirm-cost')}.innerText.trim()`), 'This video costs 0:40 · You have 4:36');
    assert.equal(await ev(`${q('confirm-translate')}.innerText.trim()`), 'Translate');
  });
  await shot('expo-web-confirm-1x');
  await step('manual From change requotes immediately, Translate disabled, then 4x rate shown', async () => {
    await ev(`${q('confirm-pair-from')}.click()`);
    await wait(50);
    assert.deepEqual(await ev(`__quoteReview.log.requotes`), ['yo']);
    assert.equal(await ev(`!!${q('confirm-cost')}`), false, 'old quote hidden');
    assert.equal(await ev(`${q('confirm-translate')}.innerText.trim()`), 'Updating cost…');
    assert.equal(await ev(`${q('confirm-translate')}.getAttribute('aria-disabled')`), 'true');
    await ev(`${q('confirm-translate')}.click()`);
    assert.equal(await ev(`__quoteReview.log.starts`), 0, 'no start while pending');
    await shot('expo-web-confirm-requoting');
    await until(`!!${q('confirm-cost')}`, 'requoted');
    assert.equal(await ev(`${q('confirm-cost')}.innerText.trim()`), 'Tamil voice from Yoruba uses 4× minutes · This video costs 2:40 · You have 4:36');
    assert.match(await ev(`${q('confirm-pair-from')}.innerText`), /From:\s*Yoruba/);
  });
  await shot('expo-web-confirm-4x');
  await step('audio results render audio controls without a video frame',async()=>{
    await ev('__quoteReview.api.audio()');
    await until('!!document.querySelector("#quote-review audio")','audio player mounted');
    assert.equal(await ev('document.querySelectorAll("#quote-review video").length'),0);
    assert.equal(await ev('document.querySelector("#quote-review").innerText.includes("voice-note.opus")'),true);
    const before=await ev('__quoteReview.log.audioFallback');
    await ev('document.querySelector("#quote-review audio").dispatchEvent(new Event("error"))');
    assert.equal(await ev('__quoteReview.log.audioFallback'),before+1);
  });
  await shot('expo-web-audio-result');
} finally { ws?.close(); chrome.kill('SIGKILL'); }
let fail = 0;
for (const [s, n, m] of results) { console.log(`${s === 'ok' ? 'ok  ' : 'FAIL'} ${n}${m ? ' :: ' + m : ''}`); if (s !== 'ok') fail++; }
process.exit(fail || !results.length ? 1 : 0);
