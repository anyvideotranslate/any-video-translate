// Isolated Expo WEB review (NOT Android native) of the real TranslateOptions in each track state.
// Injected into the running Expo web page; nothing is uploaded, no jobs, no charges.
// Usage: TRANSLATE_REVIEW_URL=https://<expo-web-url> node scripts/audio-tracks-review.mjs
// Screenshots: generated-artifacts/audio-tracks-review/*.png
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';

async function buildFixture() {
  const ts = createRequire(import.meta.url)('typescript');
  const src = await fs.readFile(new URL('../components/TranslateOptions.tsx', import.meta.url), 'utf8');
  const code = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  return `(${mount.toString()})(${JSON.stringify(code)})`;
}
function mount(code) {
  const all = Array.from(__r.getModules().values()).map(m => m.publicModule?.exports).filter(Boolean);
  const R = all.find(e => e.createElement && e.useState), D = all.find(e => e.createRoot), RN = all.find(e => e.View && e.Pressable && e.StyleSheet);
  const S = all.find(e => e.C?.paper && e.F?.display), SVG = all.find(e => e.Path && e.Circle && e.default), JSX = all.find(e => e.jsx && e.jsxs);
  for (const [n, v] of Object.entries({ R, D, RN, S, SVG, JSX })) if (!v) throw Error(`Missing fixture dependency: ${n}`);
  const base = { react: R, 'react/jsx-runtime': JSX, 'react-native': RN, 'react-native-svg': SVG, '@/constants/translationStyles': S };
  const exp = {}; new Function('require', 'exports', code)((n) => { if (n in base) return base[n]; throw Error(`Unexpected: ${n}`); }, exp);
  const h = R.createElement;
  let setState;
  function Harness() {
    const [st, set] = R.useState({ audioOnly: false, voiceAvailable: true, subtitlesOnly: false, addSubtitles: true, pct: 20 });
    setState = set;
    return h(RN.View, { style: { padding: 16, backgroundColor: S.C.white } }, h(exp.TranslateOptions, {
      subtitlesOnly: st.subtitlesOnly, onSubtitlesOnly: () => {}, voiceAvailable: st.voiceAvailable, languageName: 'French',
      addSubtitles: st.addSubtitles, onAddSubtitles: () => {}, originalAudioPercent: st.pct, onOriginalAudioPercent: () => {}, audioOnly: st.audioOnly }));
  }
  document.querySelector('#root').style.display = 'none';
  document.querySelector('#tracks-review')?.remove();
  const el = document.createElement('div'); el.id = 'tracks-review';
  el.style.cssText = 'position:fixed;inset:0;z-index:9999;background:#FAF6F0;overflow:auto';
  document.body.appendChild(el);
  D.createRoot(el).render(h(Harness));
  window.__tracks = { set: (s) => setState((p) => ({ ...p, ...s })) };
}

const port = 9850 + Math.floor(Math.random() * 90);
const chrome = spawn('chromium', ['--headless=new', '--no-sandbox', '--disable-gpu', `--remote-debugging-port=${port}`, `--user-data-dir=/tmp/avt-tracks-${port}`, 'about:blank'], { stdio: 'ignore' });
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
  const until = async (x, w) => { for (let i = 0; i < 600; i++) { if (await ev(x)) return; await wait(100); } throw Error(`Timed out: ${w ?? x}`); };
  const has = t => ev(`!!document.querySelector('[data-testid="${t}"]')`);
  const text = () => ev(`document.querySelector('#tracks-review').innerText`);
  const out = new URL('../../../generated-artifacts/audio-tracks-review/', import.meta.url);
  const shot = async name => { const r = await cmd('Page.captureScreenshot', { format: 'png' }); await fs.mkdir(out, { recursive: true }); await fs.writeFile(new URL(`${name}.png`, out), Buffer.from(r.data, 'base64')); };
  const step = async (n, fn) => { try { await fn(); results.push(['ok', n]); } catch (e) { results.push(['FAIL', n, e.message]); } };
  const url = process.env.TRANSLATE_REVIEW_URL || (process.env.REPLIT_EXPO_DEV_DOMAIN ? `https://${process.env.REPLIT_EXPO_DEV_DOMAIN}` : undefined);
  assert.ok(url, 'Set TRANSLATE_REVIEW_URL');
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await cmd('Page.navigate', { url });
  await until(`typeof __r !== 'undefined' && Array.from(__r.getModules().values()).some(m => m.publicModule?.exports?.BrandLogo)`, 'Expo web app loaded');
  await ev(await buildFixture());
  await until(`!!document.querySelector('[data-testid="translate-options"]')`, 'options mounted');
  await step('video: all options shown', async () => {
    assert.equal(await has('opt-subs-only'), true); assert.equal(await has('also-subs'), true); assert.equal(await has('audio-note'), false);
  });
  await shot('video');
  await step('audio: dub forced, subtitles hidden, slider kept, exact note', async () => {
    await ev(`__tracks.set({ audioOnly: true })`); await wait(150);
    assert.equal(await has('opt-subs-only'), false); assert.equal(await has('also-subs'), false); assert.equal(await has('original-sound'), true);
    assert.ok((await text()).includes('Audio file: subtitles aren\u2019t available.'));
  });
  await shot('audio');
  await step('audio with no voice: guidance, slider kept, no subtitle fallback', async () => {
    await ev(`__tracks.set({ audioOnly: true, voiceAvailable: false })`); await wait(150);
    assert.equal(await has('audio-needs-voice'), true); assert.equal(await has('original-sound'), true); assert.equal(await has('opt-subs-only'), false);
  });
  await shot('audio-no-voice');
  await step('switching back to video restores options', async () => {
    await ev(`__tracks.set({ audioOnly: false, voiceAvailable: true })`); await wait(150);
    assert.equal(await has('opt-subs-only'), true); assert.equal(await has('also-subs'), true);
  });
} finally { ws?.close(); chrome.kill('SIGKILL'); }
let fail = 0;
for (const [s, n, m] of results) { console.log(`${s === 'ok' ? 'ok  ' : 'FAIL'} ${n}${m ? ' :: ' + m : ''}`); if (s !== 'ok') fail++; }
process.exit(fail || !results.length ? 1 : 0);
