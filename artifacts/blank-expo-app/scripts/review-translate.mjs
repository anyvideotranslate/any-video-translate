// Browser review of the Expo web build (NOT Android native). Requires the Expo web dev server.
// Usage: TRANSLATE_REVIEW_URL=https://<expo-web-url> node scripts/review-translate.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import { buildTranslateFixture } from './translate-review-fixture.mjs';

const port = 9400 + Math.floor(Math.random() * 400);
const chrome = spawn('chromium', ['--headless', '--no-sandbox', '--disable-gpu', `--remote-debugging-port=${port}`, `--user-data-dir=/tmp/avt-translate-review-${port}`, 'about:blank'], { stdio: 'ignore' });
const wait = ms => new Promise(r => setTimeout(r, ms));
let ws;
try {
  let tabs;
  for (let i = 0; i < 40 && !tabs; i++) { try { tabs = await (await fetch(`http://127.0.0.1:${port}/json`)).json(); } catch { await wait(250); } }
  assert.ok(tabs, 'Chromium must start');
  ws = new WebSocket(tabs.find(t => t.type === 'page').webSocketDebuggerUrl);
  await new Promise(r => { ws.onopen = r; });
  let id = 0; const pending = new Map();
  ws.onmessage = e => { const m = JSON.parse(e.data); if (!m.id) return; const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(m.error) : p.resolve(m.result); };
  const cmd = (method, params = {}) => new Promise((resolve, reject) => { const n = ++id; pending.set(n, { resolve, reject }); ws.send(JSON.stringify({ id: n, method, params })); });
  const ev = async x => { const r = await cmd('Runtime.evaluate', { expression: x, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw Error(JSON.stringify(r.exceptionDetails)); return r.result.value; };
  const until = async x => { for (let i = 0; i < 480; i++) { if (await ev(x)) return; await wait(250); } throw Error(`Timed out: ${x}`); };
  // React Native Web portals the Modal outside the fixture root. Scope those
  // controls to its own dialog, never the hidden live application.
  const q = t => `document.querySelector('#translate-review [data-testid="${t}"], [data-testid="confirm-sheet"] [data-testid="${t}"]${t === 'confirm-sheet' ? ', [data-testid="confirm-sheet"]' : ''}')`;
  const text = () => ev(`document.querySelector('#translate-review').innerText + (document.querySelector('[data-testid="confirm-sheet"]')?.innerText || '')`);
  const outputDir = new URL('../../../generated-artifacts/translate-flow-review/', import.meta.url);
  const shot = async name => { const r = await cmd('Page.captureScreenshot', { format: 'png' }); await fs.mkdir(outputDir, { recursive: true }); await fs.writeFile(new URL(`${name}.png`, outputDir), Buffer.from(r.data, 'base64')); };
  const url = process.env.TRANSLATE_REVIEW_URL || (process.env.REPLIT_EXPO_DEV_DOMAIN ? `https://${process.env.REPLIT_EXPO_DEV_DOMAIN}` : undefined);
  assert.ok(url, 'Set TRANSLATE_REVIEW_URL');
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await cmd('Page.navigate', { url });
  await until(`typeof __r !== 'undefined' && !!document.querySelector('[data-testid="tab-credits"]')`);
  await ev(await buildTranslateFixture());
  await until(`!!${q('choose-media')}`);
  await shot('expo-web-step1-empty');

  // D: two files -> first only + exact notice
  await ev(`__translateReview.pick(2)`);
  await until(`!!${q('check-cost')}`);
  assert.equal(await ev(`${q('fixture-message')}.textContent`), 'One video at a time for now. We used the first one.');
  assert.match(await text(), /holiday-clip\.mp4/); assert.doesNotMatch(await text(), /second-1\.mp4/);
  assert.equal(await ev(`!!${q('translate-start')}`), false, 'step 1: only Check cost');
  await shot('expo-web-step1-check-cost');

  // B: Check cost -> compact cost, only Translate + change link
  await ev(`${q('check-cost')}.click()`);
  await until(`${q('confirm-translate')}?.textContent === 'Translate'`);
  assert.equal(await ev(`${q('confirm-cost')}.textContent.trim()`), '0:50 · 1 minute');
  assert.doesNotMatch(await text(), /Spoken language: English|translation \+|You have 30 minutes/);
  assert.equal(await ev(`!!${q('confirm-change-selection')}`), false);
  assert.equal(await ev(`!!${q('confirm-pair-from')}`), false);
  assert.ok(await ev(`!!${q('confirm-change-language')}`));
  assert.doesNotMatch(await text(), /Check cost|server confirms|Rounded up/i);
  await shot('expo-web-step2-translate');
  await ev(`document.querySelector('[data-testid="confirm-sheet"] [aria-label="Close confirmation"]').click()`);
  await until(`!${q('confirm-sheet')}`);
  assert.equal(await ev(`!!${q('home-change-selection')}`), false);
  await ev(`window.__translateReview.state({entries: [], prepared: null})`);
  await until(`!!${q('choose-media')}`);
  assert.equal(await ev(`__translateReview.log.removed`), 1);

  // Sheet dismissed after cost: home shows only Translate + change link; Translate starts directly.
  await ev(`__translateReview.pick(1)`); await until(`!!${q('check-cost')}`);
  await ev(`${q('check-cost')}.click()`); await until(`${q('confirm-translate')}?.textContent === 'Translate'`);
  await ev(`document.querySelector('[data-testid="confirm-sheet"] [aria-label="Close confirmation"]').click()`);
  await until(`!!${q('translate-start')} && !${q('confirm-sheet')}`);
  assert.equal(await ev(`${q('translate-start')}.textContent`), 'Translate');
  assert.equal(await ev(`!!${q('check-cost')}`), false);
  assert.equal(await ev(`!!${q('home-change-selection')}`), false);
  await shot('expo-web-home-cost-ready');
  await ev(`${q('translate-start')}.click()`);
  await until(`!!${q('result-transcript')}`);
  assert.equal(await ev(`__translateReview.log.starts`), 1, 'one tap starts');
  await ev(`${q('result-translate-another')}.click()`); await until(`!!${q('choose-media')}`);

  // C: finished job -> player directly (Download, Share, Translate another, transcript)
  await ev(`__translateReview.pick(1)`); await until(`!!${q('check-cost')}`);
  await ev(`${q('check-cost')}.click()`); await until(`${q('confirm-translate')}?.textContent === 'Translate'`);
  await ev(`${q('confirm-translate')}.click()`);
  await until(`!!${q('result-transcript')}`);
  const t = await text();
  for (const s of ['Download', 'Share', 'Translate another', 'Transcript']) assert.ok(t.includes(s), s);
  assert.doesNotMatch(t, /Watch it now/);
  await shot('expo-web-finished-player');
   console.log('Expo web (NOT Android native) translate review passed. Screenshots in generated-artifacts/translate-flow-review/expo-web-*.png');
} finally { ws?.close(); chrome.kill('SIGTERM'); }
