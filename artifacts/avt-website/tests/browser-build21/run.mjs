// Build 21 focused browser checks: Watch download menu + uncertain-source quote. Isolated fixture, network mocked in-page.
import { build } from "vite";
import react from "@vitejs/plugin-react";
import tailwind from "@tailwindcss/vite";
import path from "node:path";
import http from "node:http";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFile, writeFile, mkdir } from "node:fs/promises";
const here = path.dirname(new URL(import.meta.url).pathname);
const out = "/tmp/avt-build21-fixture";
await build({ root: here, logLevel: "error", configFile: false, plugins: [react(), tailwind()], base: "/",
  resolve: { alias: { "@clerk/react": path.join(here, "clerk-stub.tsx"), "@": path.resolve(here, "../../src") } },
  build: { outDir: out, emptyOutDir: true, minify: false } });
const srv = http.createServer(async (q, s) => { try { const u = q.url.split("?")[0]; const p = path.join(out, u.startsWith("/assets/") ? u : "index.html"); const b = await readFile(p); s.setHeader("Content-Type", p.endsWith(".js") ? "text/javascript" : p.endsWith(".css") ? "text/css" : "text/html"); s.end(b); } catch { s.statusCode = 404; s.end(); } });
await new Promise((r) => srv.listen(0, "127.0.0.1", r));
const url = `http://127.0.0.1:${srv.address().port}/`;
const port = 9950 + Math.floor(Math.random() * 40);
const chrome = spawn("chromium", ["--headless=new", "--no-sandbox", "--disable-gpu", `--remote-debugging-port=${port}`, `--user-data-dir=/tmp/avt-b21-${port}`, "about:blank"], { stdio: "ignore" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shotsDir = path.resolve(here, "../../../../generated-artifacts/build21");
const results = [];
try {
  let target;
  for (let i = 0; i < 100 && !target; i++) { try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === "page"); } catch { await sleep(200); } }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));
  let id = 0; const pending = new Map(); const errs = [];
  ws.addEventListener("message", (e) => { const m = JSON.parse(e.data); pending.get(m.id)?.(m); if (m.method === "Runtime.exceptionThrown") errs.push(m.params.exceptionDetails.exception?.description); });
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const ev = async (x) => { const r = await send("Runtime.evaluate", { expression: x, awaitPromise: true, returnByValue: true }); if (r.result?.exceptionDetails) throw Error(JSON.stringify(r.result.exceptionDetails) + errs.join("\n")); return r.result.result.value; };
  const until = async (x, what) => { for (let i = 0; i < 80; i++) { if (await ev(x)) return; await sleep(100); } throw Error("Timed out: " + (what ?? x) + " " + errs.join("\n")); };
  const shot = async (name, sel) => { if (sel) { await ev(`document.querySelector(${JSON.stringify(sel)})?.scrollIntoView({block:"center"})`); await sleep(80); } await mkdir(shotsDir, { recursive: true }); const r = await send("Page.captureScreenshot", { format: "png" }); await writeFile(path.join(shotsDir, name + ".png"), Buffer.from(r.result.data, "base64")); };
  const step = async (name, fn) => { try { await fn(); results.push(["ok", name]); } catch (e) { results.push(["FAIL", name, e.message]); } };
  await send("Runtime.enable");
  const trig = `document.querySelector('[data-testid=subtitle-download-trigger]')`;
  const items = `[...document.querySelectorAll('[role=menu] [role=menuitem]')].map(b=>b.textContent)`;
  const load = async (cfg, view) => {
    await send("Page.navigate", { url }); await until(`document.getElementById('out')?.textContent === 'READY'`);
    if (cfg) await ev(`Object.assign(__t.cfg, ${JSON.stringify(cfg)})`);
    if (view) { await ev(`__t.watch('${view}')`); await until(`!!${trig}`, "watch download trigger"); }
  };
  for (const [width, height, device] of [[1280, 1000, "desktop"], [390, 1100, "mobile"]]) {
    await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: device === "mobile" });
    await step(`${device}: captioned video menu is full-size with exactly 3 options; Escape/outside close; select dispatches`, async () => {
      await load({ subs: true, audioOnly: false, textStatus: 200 }, "v1");
      assert.equal(await ev(`${trig}.className`), "avt-btn");
      assert.ok(await ev(`${trig}.getBoundingClientRect().height`) >= 44);
      assert.equal(await ev(`[...document.querySelectorAll('button')].some(b=>/Download with subtitles \\(MP4\\)/.test(b.textContent))`), false, "old separate MP4 button gone");
      await ev(`${trig}.click()`); await until(`${trig}.getAttribute('aria-expanded')==='true'`);
      assert.deepEqual(await ev(items), ["Video with subtitles (MP4)", "Subtitle file (.srt)", "Text only (.txt)"]);
      assert.equal(await ev(`document.activeElement.getAttribute('role')`), "menuitem");
      await shot(`web-${device}-download-menu-captioned`, "[role=menu]");
      await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
      await until(`${trig}.getAttribute('aria-expanded')==='false' && !document.querySelector('[role=menu]')`, "escape closes");
      assert.equal(await ev(`document.activeElement === ${trig}`), true, "focus returns to trigger");
      await ev(`${trig}.click()`); await until(`!!document.querySelector('[role=menu]')`);
      await ev(`document.body.dispatchEvent(new MouseEvent('mousedown',{bubbles:true}))`);
      await until(`!document.querySelector('[role=menu]')`, "outside click closes");
      for (const [key, name] of [["download", /-subtitled\.mp4$/], ["subtitles", /\.srt$/], ["text", /\.txt$/]]) {
        await ev(`${trig}.click()`); await until(`!!document.querySelector('[data-testid=subtitle-download-${key}]')`);
        await ev(`document.querySelector('[data-testid=subtitle-download-${key}]').click()`);
        await until(`!document.querySelector('[role=menu]') && !${trig}.disabled && __t.log.saved.length && ${name}.test(__t.log.saved.at(-1).name)`, `saved ${key}`);
      }
      assert.deepEqual(await ev(`__t.log.media.filter(k=>["download","subtitles","text"].includes(k))`), ["download", "subtitles", "text"]);
    });
    await step(`${device}: audio-only offers SRT+TXT; no-subtitle video offers TXT only`, async () => {
      await load({ subs: true, audioOnly: true }, "v2");
      await ev(`${trig}.click()`); await until(`!!document.querySelector('[role=menu]')`);
      assert.deepEqual(await ev(items), ["Subtitle file (.srt)", "Text only (.txt)"]);
      await shot(`web-${device}-download-menu-audio`, "[role=menu]");
      await load({ subs: false, audioOnly: false }, "v3");
      await ev(`${trig}.click()`); await until(`!!document.querySelector('[role=menu]')`);
      assert.deepEqual(await ev(items), ["Text only (.txt)"]);
      await shot(`web-${device}-download-menu-nosubs`, "[role=menu]");
    });
    await step(`${device}: TXT 404 falls back to fresh job transcript (UTF-8, sentence per line)`, async () => {
      await load({ subs: true, textStatus: 404 }, "v4");
      await ev(`${trig}.click()`); await until(`!!document.querySelector('[data-testid=subtitle-download-text]')`);
      await ev(`document.querySelector('[data-testid=subtitle-download-text]').click()`);
      await until(`__t.log.saved.length === 1`, "fallback saved");
      const saved = await ev(`__t.log.saved[0]`);
      assert.equal(saved.text, "வணக்கம்.\nநீங்கள் எப்படி இருக்கிறீர்கள்?\nनमस्ते।\nठीक है\n");
      assert.match(saved.type, /text\/plain/);
    });
    await step(`${device}: TXT 410/403 never falls back and names what failed`, async () => {
      for (const st of [410, 403]) {
        await load({ subs: true, textStatus: st }, `v5${st}`);
        await ev(`${trig}.click()`); await until(`!!document.querySelector('[data-testid=subtitle-download-text]')`);
        await ev(`document.querySelector('[data-testid=subtitle-download-text]').click()`);
        await until(`/Could not load the download link/.test(document.querySelector('.avt-info')?.textContent ?? '')`, `named failure ${st}`);
        assert.equal(await ev(`__t.log.saved.length`), 0, "no file produced");
      }
      await shot(`web-${device}-download-error-named`, ".avt-info");
    });
    await step(`${device}: uncertain source shows 3 valid one-tap candidates + Choose another, price hidden, no job`, async () => {
      await load({ uncertain: true });
      await ev(`__t.pick()`);
      await until(`!!document.querySelector('[data-testid=choose-source]')`, "source confirmation");
      assert.deepEqual(await ev(`[...document.querySelectorAll('[data-testid^=source-candidate-]')].map(b=>b.dataset.testid)`), ["source-candidate-fr", "source-candidate-en", "source-candidate-ta"]);
      assert.equal(await ev(`!!document.querySelector('[data-testid=choose-another-source]')`), true);
      assert.equal(await ev(`!!document.querySelector('[data-testid=instant-quote]')`), false, "price hidden");
      assert.equal(await ev(`/Choose it.*to see the cost/.test(document.body.textContent)`), false);
      assert.equal(await ev(`document.querySelector('button[type=submit]').disabled`), true);
      assert.equal(await ev(`document.querySelector('[data-testid=pair-from]').disabled`), false, "From stays actionable");
      await shot(`web-${device}-uncertain-source`, "[data-testid=choose-source]");
      await ev(`document.querySelector('[data-testid=choose-another-source]').click()`);
      assert.equal(await ev(`document.activeElement.dataset.testid`), "pair-from", "Choose another focuses manual selector");
      await ev(`document.querySelector('[data-testid=source-candidate-fr]').click()`);
      await until(`__t.log.quotes.some(q=>q.source_lang==='fr')`, "requote with fr");
      await until(`!document.querySelector('[data-testid=choose-source]') && !!document.querySelector('[data-testid=instant-quote]') && document.querySelector('button[type=submit]').textContent==='Translate'`, "price after confirm");
      assert.equal(await ev(`document.querySelector('[data-testid=pair-from]').value`), "fr");
      assert.equal(await ev(`__t.log.jobs`), 0, "no paid submission");
      await shot(`web-${device}-source-confirmed`, "[data-testid=instant-quote]");
    });
    await step(`${device}: manual From selection also resolves uncertainty`, async () => {
      await load({ uncertain: true });
      await ev(`__t.pick()`);
      await until(`!!document.querySelector('[data-testid=choose-source]')`);
      await ev(`(()=>{const s=document.querySelector('[data-testid=pair-from]');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(s,'ta');s.dispatchEvent(new Event('change',{bubbles:true}))})()`);
      await until(`__t.log.quotes.some(q=>q.source_lang==='ta') && !!document.querySelector('[data-testid=instant-quote]')`, "manual requote");
      assert.equal(await ev(`__t.log.jobs`), 0);
    });
  }
  ws.close();
} finally { chrome.kill("SIGKILL"); srv.close(); }
let fail = 0;
for (const [s, n, m] of results) { console.log(`${s === "ok" ? "ok  " : "FAIL"} ${n}${m ? " :: " + m : ""}`); if (s !== "ok") fail++; }
console.log("screenshots:", shotsDir);
process.exit(fail || !results.length ? 1 : 0);
