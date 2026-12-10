// Builds the isolated react-native-web fixture and runs it in headless Chromium. Network fully mocked; no provider calls.
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
const here = path.dirname(new URL(import.meta.url).pathname);
const app = path.resolve(here, '../..');
const { build } = await import(path.resolve(app, '../avt-website/node_modules/vite/dist/node/index.js'));
const out = '/tmp/avt-expo-failure-fixture';
const stubs = path.join(here, 'stubs.ts');
await build({ root: here, logLevel: 'error', configFile: false, base: './',
  esbuild: { jsx: 'automatic' },
  define: { __DEV__: 'false', 'process.env.NODE_ENV': '"production"', 'process.env.EXPO_PUBLIC_LOCAL_API_TEST': 'undefined', 'process.env.EXPO_PUBLIC_TRANSLATION_API_BASE': 'undefined', global: 'globalThis' },
  resolve: {
    extensions: ['.web.tsx', '.web.ts', '.web.js', '.tsx', '.ts', '.js', '.mjs', '.json'],
    alias: [
      { find: /^react-native$/, replacement: path.join(app, 'node_modules/react-native-web') },
      { find: /^@clerk\/expo$/, replacement: stubs },
      { find: /^expo-file-system$/, replacement: stubs },
      { find: /^expo-linear-gradient$/, replacement: stubs },
      { find: /^expo-application$/, replacement: stubs },
      { find: /^@\/lib\/guestTrial$/, replacement: stubs },
      { find: /^@\//, replacement: app + '/' },
    ],
  },
  build: { outDir: out, emptyOutDir: true, minify: false, commonjsOptions: { transformMixedEsModules: true } } });
const srv = http.createServer(async (q, s) => { try { const p = path.join(out, q.url === '/' ? 'index.html' : q.url); s.setHeader('Content-Type', p.endsWith('.js') ? 'text/javascript' : 'text/html'); s.end(await readFile(p)); } catch { s.statusCode = 404; s.end(); } });
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${srv.address().port}/`;
const port = 9200 + Math.floor(Math.random() * 500);
const chrome = spawn('chromium', ['--headless=new', '--no-sandbox', '--disable-gpu', `--remote-debugging-port=${port}`, `--user-data-dir=/tmp/avt-expo-failure-${port}`, 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let res; const errors = [];
try {
  let target;
  for (let i = 0; i < 100 && !target; i++) { try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page'); } catch { await sleep(200); } }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  let id = 0; const pending = new Map();
  ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); pending.get(m.id)?.(m); if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails?.exception?.description); });
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 402, height: 1000, deviceScaleFactor: 2, mobile: true });
  await send('Page.navigate', { url });
  for (let i = 0; i < 200 && !res; i++) {
    await sleep(300);
    const t = (await send('Runtime.evaluate', { expression: "document.getElementById('out')?.textContent || ''", returnByValue: true })).result?.result?.value ?? '';
    if (t.startsWith('RESULTS ')) res = JSON.parse(t.slice(8));
  }
  if (res && Object.values(res).every((v) => v === 'ok')) {
    const dir = path.resolve(app, '../../generated-artifacts/translation-failure');
    await mkdir(dir, { recursive: true });
    await send('Runtime.evaluate', { expression: "document.getElementById('out').style.display='none'" });
    for (const k of ['released', 'checking', 'retryError', 'library', 'mediaGone']) {
      await send('Runtime.evaluate', { expression: `__review.${k}()`, awaitPromise: true });
      await sleep(300);
      const img = await send('Page.captureScreenshot', { format: 'png' });
      await writeFile(path.join(dir, `expo-phone-${k}.png`), Buffer.from(img.result.data, 'base64'));
    }
    console.log('Screenshots in generated-artifacts/translation-failure (expo-phone-*.png)');
  }
  ws.close();
} finally { chrome.kill('SIGKILL'); srv.close(); }
if (!res) { console.error('fixture did not finish', errors); process.exit(1); }
let fail = 0;
for (const [k, v] of Object.entries(res)) { console.log(`${v === 'ok' ? 'ok  ' : 'FAIL'} ${k}${v === 'ok' ? '' : ' :: ' + v}`); if (v !== 'ok') fail++; }
process.exit(fail ? 1 : 0);
