// Save layout-review images only. Fixture APIs do not contact real billing.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import { buildCreditsFixture } from './credits-review-fixture.mjs';

const chrome = spawn('chromium', [
  '--headless', '--no-sandbox', '--disable-gpu', '--remote-debugging-port=9223',
  '--user-data-dir=/tmp/avt-credits-review', 'about:blank',
], { stdio: 'ignore' });
const OUT = process.env.REVIEW_OUT_DIR || '../../generated-artifacts/review';
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
let ws;
try {
  let tabs;
  for (let i = 0; i < 40; i++) {
    try { tabs = await (await fetch('http://127.0.0.1:9223/json')).json(); break; }
    catch { await wait(250); }
  }
  assert.ok(tabs, 'Chromium must start');
  ws = new WebSocket(tabs.find(t => t.type === 'page').webSocketDebuggerUrl);
  await new Promise(resolve => { ws.onopen = resolve; });
  let id = 0;
  const pending = new Map();
  ws.onmessage = event => {
    const response = JSON.parse(event.data);
    if (!response.id) return;
    const handler = pending.get(response.id);
    pending.delete(response.id);
    response.error ? handler.reject(response.error) : handler.resolve(response.result);
  };
  const cmd = (method, params = {}) => new Promise((resolve, reject) => {
    const n = ++id;
    pending.set(n, { resolve, reject });
    ws.send(JSON.stringify({ id: n, method, params }));
  });
  const ev = async expression => {
    const result = await cmd('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw Error(JSON.stringify(result.exceptionDetails));
    return result.result.value;
  };
  const until = async expression => {
    for (let i = 0; i < 160; i++) {
      if (await ev(expression)) return;
      await wait(250);
    }
    throw Error(`Timed out: ${expression}`);
  };
  const size = (width, height) => cmd('Emulation.setDeviceMetricsOverride', {
    width, height, deviceScaleFactor: 1, mobile: true,
  });
  const shot = async name => {
    const result = await cmd('Page.captureScreenshot', { format: 'png' });
    await fs.mkdir(OUT, { recursive: true });
    await fs.writeFile(`${OUT}/${name}.png`, Buffer.from(result.data, 'base64'));
  };
  const url = process.env.CREDITS_REVIEW_URL ||
    (process.env.REPLIT_EXPO_DEV_DOMAIN ? `https://${process.env.REPLIT_EXPO_DEV_DOMAIN}` : undefined);
  assert.ok(url, 'Set CREDITS_REVIEW_URL');
  await size(390, 844);
  await cmd('Page.navigate', { url });
  await until(`!!document.querySelector('[data-testid="tab-credits"]')`);
  await ev(`document.querySelector('[data-testid="tab-credits"]').click()`);
  await until(`document.body.textContent.includes('Google Play top-ups are available in the Android app.')`);
  assert.ok(await ev(`!!document.querySelector('[data-testid="app-top-bar"] [data-testid="credits-chip"]') && !!document.querySelector('[data-testid="header-account"]')`), 'Header balance must sit beside the account button');
  assert.match(await ev(`document.querySelector('[data-testid="credits-no-subscription"]').textContent`), /No subscription needed\. Buy minutes when you need them, and use them at your own pace\./);
  await wait(200);
  await shot('credits-signed-out-review');
  await ev(await buildCreditsFixture());
  await until(`document.querySelector('#credits-review [data-testid="credits-buy"]')?.textContent.includes('$9.99')`);
  assert.equal(await ev(`document.querySelector('#credits-review [data-testid="credits-store-message"]')?.textContent ?? ''`), '');
  for (const [width, height, file] of [
    [390, 844, 'credits-phone-review'],
    [320, 568, 'credits-small-review'],
  ]) {
    await size(width, height);
    await wait(200);
    assert.equal(await ev(`document.querySelector('#credits-review').scrollWidth > ${width}`), false);
    await shot(file);
  }
  await size(390, 1600);
  await until(`document.querySelectorAll('#credits-review [data-testid="credits-history-row"]').length === 4`);
  await wait(200);
  await shot('credits-history-fixture');
  assert.equal(await ev(`document.querySelectorAll('#credits-review [data-testid^="credit-pack-"]').length`), 4, 'Exactly four packs');
  assert.match(await ev(`document.querySelector('#credits-review [data-testid="credits-chip"]').textContent`), /5 min/);
  await size(1280, 900);
  await wait(300);
  await shot('credits-desktop-fixture');
  await size(390, 1600);
  await ev(`window.__creditsReview.reset({ history: 'empty' })`);
  await until(`!!document.querySelector('#credits-review [data-testid="credits-history-empty"]')`);
  await wait(200);
  await shot('credits-history-empty-fixture');
  await ev(`window.__creditsReview.reset({ history: 'error' })`);
  await until(`!!document.querySelector('#credits-review [data-testid="credits-history-retry"]')`);
  await wait(200);
  await shot('credits-history-error-fixture');
  await size(390, 844);
  await ev(`window.__creditsReview.reset({ balance: 0, shortage: true })`);
  await until(`!!document.querySelector('[data-testid="confirm-get-minutes"]')`);
  assert.equal(await ev(`!!document.querySelector('[data-testid="confirm-translate"]')`), false, 'Translate must be replaced');
  assert.match(await ev(`document.querySelector('[data-testid="confirm-cost"]').textContent`), /^This 1:48 video costs 2 minutes · You have 0$/);
   assert.equal(await ev(`!!document.querySelector('[data-testid="confirm-insufficient"]')`), false, 'No duplicate shortage warning');
   assert.equal(await ev(`getComputedStyle(document.querySelector('[data-testid="confirm-cost"]')).color`), 'rgb(164, 22, 26)', 'Single top cost line turns red');
  assert.equal(await ev(`document.querySelector('[data-testid="confirm-get-minutes"]').textContent`), 'Buy minutes');
  await wait(300);
  await shot('credits-shortage-fixture');
  console.log('Credits review images saved at 390×844 and 320×568. No real purchases or credits changed.');
} finally {
  ws?.close();
  chrome.kill('SIGTERM');
}