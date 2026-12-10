// Small CDP helper for local visual reviews; no app or provider data mutation.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';

export const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

export async function reviewBrowser(name, port = 9224) {
  const chrome = spawn('chromium', [
    '--headless', '--no-sandbox', '--disable-gpu', `--remote-debugging-port=${port}`,
    `--user-data-dir=/tmp/avt-${name}-review`, 'about:blank',
  ], { stdio: 'ignore' });
  let ws;
  const close = () => { ws?.close(); chrome.kill('SIGTERM'); };
  try {
    let tabs;
    for (let i = 0; i < 40; i++) {
      try { tabs = await (await fetch(`http://127.0.0.1:${port}/json`)).json(); break; }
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
      for (let i = 0; i < 80; i++) {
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
      await fs.mkdir('screenshots', { recursive: true });
      await fs.writeFile(`screenshots/${name}.png`, Buffer.from(result.data, 'base64'));
    };
    return { cmd, ev, until, size, shot, close };
  } catch (error) {
    close();
    throw error;
  }
}