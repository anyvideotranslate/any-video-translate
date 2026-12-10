// Isolated rendered test: real SiteHeader + UploadForm in headless Chromium, network mocked in-page.
import { build } from "vite";
import react from "@vitejs/plugin-react";
import tailwind from "@tailwindcss/vite";
import path from "node:path";
import http from "node:http";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFile, writeFile, mkdir } from "node:fs/promises";
const here = path.dirname(new URL(import.meta.url).pathname);
const out = "/tmp/avt-quote-selectors-fixture";
await build({ root: here, logLevel: "error", configFile: false, plugins: [react(), tailwind()], base: "./",
  resolve: { alias: { "@clerk/react": path.join(here, "clerk-stub.tsx"), "@": path.resolve(here, "../../src") } },
  build: { outDir: out, emptyOutDir: true, minify: false } });
const srv = http.createServer(async (q, s) => { try { const p = path.join(out, q.url === "/" ? "index.html" : q.url.split("?")[0]); const b = await readFile(p); s.setHeader("Content-Type", p.endsWith(".js") ? "text/javascript" : p.endsWith(".css") ? "text/css" : "text/html"); s.end(b); } catch { s.statusCode = 404; s.end(); } });
await new Promise((r) => srv.listen(0, "127.0.0.1", r));
const url = `http://127.0.0.1:${srv.address().port}/`;
const port = 9850 + Math.floor(Math.random() * 100);
const chrome = spawn("chromium", ["--headless=new", "--no-sandbox", "--disable-gpu", "--autoplay-policy=no-user-gesture-required", `--remote-debugging-port=${port}`, `--user-data-dir=/tmp/avt-quote-profile-${port}`, "about:blank"], { stdio: "ignore" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shotsDir = path.resolve(here, "../../../../generated-artifacts/quote-selectors-review");
const results = [];
try {
  let target;
  for (let i = 0; i < 100 && !target; i++) { try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === "page"); } catch { await sleep(200); } }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));
  let id = 0; const pending = new Map(); const errs = [];
  ws.addEventListener("message", (e) => { const m = JSON.parse(e.data); pending.get(m.id)?.(m); if (m.method === "Runtime.exceptionThrown") errs.push(m.params.exceptionDetails.exception?.description); });
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const ev = async (expression) => { const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }); if (r.result?.exceptionDetails) throw Error(JSON.stringify(r.result.exceptionDetails) + errs.join("\n")); return r.result.result.value; };
  const until = async (x, what) => { for (let i = 0; i < 100; i++) { if (await ev(x)) return; await sleep(100); } throw Error("Timed out: " + (what ?? x) + " " + errs.join("\n")); };
  const shot = async (name) => { await mkdir(shotsDir, { recursive: true }); const r = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true }); await writeFile(path.join(shotsDir, name + ".png"), Buffer.from(r.result.data, "base64")); };
  await send("Runtime.enable");
  const btn = `[...document.querySelectorAll('button[type=submit]')][0]`;
  const quote = `document.querySelector('[data-testid=instant-quote]')`;
  const setSel = (tid, v) => `(() => { const s = document.querySelector('[data-testid=${tid}]'); const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set; set.call(s, '${v}'); s.dispatchEvent(new Event('change', { bubbles: true })); })()`;
  const step = async (name, fn) => { try { await fn(); results.push(["ok", name]); } catch (e) { results.push(["FAIL", name, e.message]); } };
  for (const [width, height, device] of [[1280, 1000, "desktop"], [390, 1200, "mobile"]]) {
    await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: device === "mobile" });
    await send("Page.navigate", { url });
    await until(`document.getElementById('out')?.textContent === 'READY'`);
    await step(`${device}: account menu has no Minutes item; balance pill links to /minutes`, async () => {
      await until(`document.querySelector('[data-testid=header-balance]')?.textContent === '4:36'`, "balance 4:36");
      assert.equal(await ev(`document.querySelectorAll('[data-testid=user-menu-link]').length`), 0);
      assert.match(await ev(`document.querySelector('a.avt-balance').getAttribute('href')`), /\/minutes$/);
    });
    await shot(`web-${device}-header`);
    await step(`${device}: background preparation shows exact quote without repricing warnings or a job`, async () => {
      await ev(`__q.pick()`);
      await until(`${btn}?.textContent === 'Translate' && !${btn}.disabled`, "background preparation complete");
      await until(`!!${quote}`, "first quote");
      assert.equal(await ev(`__q.log.prepares.length`), 1, "background prepare called once");
      assert.equal(await ev(`!!document.querySelector('[data-testid=repriced]')`), false);
      assert.equal(await ev(`__q.log.prepares[0].source_lang`), "auto");
       assert.match(await ev(`${quote}.textContent`), /This video costs 0:40/);
       assert.equal(await ev(`!!document.querySelector('[data-testid=pair-from]') && !!document.querySelector('[data-testid=pair-to]')`), true);
      assert.equal(await ev(`!!document.querySelector('[data-testid=change-step1]')`), false);
      assert.equal(await ev(`document.querySelector('[data-testid=pair-from]').selectedOptions[0].text`), "English (detected)");
      assert.equal(await ev(`__q.log.jobs`), 0, "no job started");
      assert.match(await ev(`document.querySelector('[data-testid=pair-to] [role=combobox]').textContent`), /^Tamil/);
      assert.equal(await ev(`${btn}.textContent`), "Translate");
    });
    await shot(`web-${device}-selectors-1x`);
    await step(`${device}: options update the estimate immediately; server confirms 4.25× and subtitles-only 0.5×`, async () => {
      const before = await ev(`__q.log.quotes.length`);
       await ev(`document.querySelector('[data-testid=pair-to] [role=combobox]').click()`);
       await until(`!!document.querySelector('[role=listbox]')`, "target listbox open");
       await shot(`web-${device}-target-listbox`);
       await ev(`[...document.querySelectorAll('[role=listbox] [role=option]')].find((o) => /^Yor/.test(o.textContent)).click()`);
       assert.match(await ev(`document.querySelector('[data-testid=pair-to] [role=combobox]').textContent`), /^Yor/);
      await sleep(50);
      assert.equal(await ev(`__q.log.quotes.length`), before + 1, "requote sent without pressing Check cost");
       assert.equal(await ev(`__q.log.quotes.at(-1).target_lang`), "yo");
       assert.equal(await ev(`!!${quote}`), true, "instant estimate stays visible");
      assert.equal(await ev(`${btn}.disabled`), true, "Translate disabled while pending");
       assert.equal(await ev(`${btn}.textContent`), "Checking language…");
      await shot(`web-${device}-requote-pending`);
       await until(`${btn}?.disabled === false`, "requoted price");
       assert.match(await ev(`${quote}.textContent`), /2:40/);
        assert.equal(await ev(`!!document.querySelector('[data-testid=repriced]')`), false, "manual price increases stay quiet");
       await ev(`document.querySelector('[data-testid=also-subs]').click()`);
       await until(`${btn}?.disabled === false`);
       assert.match(await ev(`${quote}.textContent`), /2:50/);
       assert.match(await ev(`${quote}.textContent`), /4× minutes/);
        assert.equal(await ev(`!!document.querySelector('[data-testid=repriced]')`), false);
       // Original sound slider: real keyboard steps on the focused range input (5% each).
       assert.match(await ev(`document.querySelector('label[for=to-range]').textContent`), /\(0%\)/);
       assert.match(await ev(`document.querySelector('.to-hint.off')?.textContent ?? ''`), /^Original sound off$/);
       await ev(`document.querySelector('[data-testid=original-sound]').focus()`);
       for (let k = 0; k < 4; k++) { await send("Input.dispatchKeyEvent", { type: "keyDown", key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 }); await send("Input.dispatchKeyEvent", { type: "keyUp", key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 }); }
       await until(`document.querySelector('[data-testid=original-sound]').value === '20'`, "slider at 20");
       assert.match(await ev(`document.querySelector('label[for=to-range]').textContent`), /Original sound \(20%\)/);
       assert.equal(await ev(`[...document.querySelectorAll('.to-hint')].some((h) => h.textContent === 'Hear original sound faintly also.')`), true);
       await until(`${btn}?.disabled === false && __q.log.quotes.at(-1).original_audio_percent === 20`, "requote with 20%");
       await shot(`web-${device}-slider-20`);
       await ev(`document.querySelector('[data-testid=opt-subs-only]').click()`);
       await until(`${btn}?.disabled === false`);
       assert.match(await ev(`${quote}.textContent`), /0:20/);
      assert.equal(await ev(`${btn}.textContent`), "Translate");
      assert.equal(await ev(`${btn}.disabled`), false);
      assert.equal(await ev(`__q.log.prepares.length`), 1, "prepared transcript reused, no second prepare");
      assert.equal(await ev(`__q.log.stages`), 1, "no second upload");
      assert.equal(await ev(`__q.log.jobs`), 0, "still no job");
    });
    await shot(`web-${device}-selectors-4x`);
    await step(`${device}: one subtitle button opens SRT/TXT menu and dispatches only the selected format`,async()=>{
      const trigger = `document.querySelector('[data-testid=subtitle-download-trigger]')`;
      await ev(`${trigger}.click()`);
      await until(`document.querySelectorAll('#subtitle-menu-fixture [role=menuitem]').length === 2`);
      assert.equal(await ev(`document.querySelectorAll('[data-testid=subtitle-download-trigger]').length`),1);
      assert.equal(await ev(`document.activeElement.dataset.testid`),"subtitle-download-subtitles");
      await shot(`web-${device}-subtitle-menu`);
      await send("Input.dispatchKeyEvent",{type:"keyDown",key:"Escape",code:"Escape",windowsVirtualKeyCode:27});
      await until(`${trigger}.getAttribute('aria-expanded') === 'false'`);
      assert.equal(await ev(`document.activeElement.dataset.testid`),"subtitle-download-trigger");
      for (const kind of ["subtitles","text"]) {
        await ev(`${trigger}.click()`);
        await until(`!!document.querySelector('[data-testid=subtitle-download-${kind}]')`);
        await ev(`document.querySelector('[data-testid=subtitle-download-${kind}]').click()`);
        await until(`${trigger}.getAttribute('aria-expanded') === 'false'`);
      }
      assert.deepEqual(await ev(`__q.menuFormats`),["subtitles","text"]);
      await ev(`__q.setMenuSubs(false)`); await sleep(30);
      await ev(`${trigger}.click()`);
      await until(`document.querySelectorAll('#subtitle-menu-fixture [role=menuitem]').length === 1`);
      assert.equal(await ev(`!!document.querySelector('[data-testid=subtitle-download-subtitles]')`),false);
      await ev(`document.body.dispatchEvent(new MouseEvent('mousedown',{bubbles:true}))`);
      await until(`${trigger}.getAttribute('aria-expanded') === 'false'`);
    });
    await step(`${device}: actual browser Back refetches balance, without replaying starter or a charge`,async()=>{
      await ev(`__navigate('/library')`);
      await sleep(250);
      await shot(`web-${device}-back-before`);
      const reads=await ev(`__q.log.other.filter(p=>p==='/api/credits').length`);
      await ev(`__q.setBalance(216);history.back()`);
      await until(`document.querySelector('[data-testid=header-balance]')?.textContent === '3:36'`,"fresh 3:36 balance after Back");
      assert.ok(await ev(`__q.log.other.filter(p=>p==='/api/credits').length`) > reads);
      assert.equal(await ev(`__q.log.jobs`),0);
      await shot(`web-${device}-back-after`);
    });
    await step(`${device}: playback highlights subtitles without scrolling the page or transcript`,async()=>{
      await ev(`__q.showWatch()`);
      await until(`document.querySelectorAll('.avt-tr button').length === 80 && document.querySelector('video')?.readyState >= 1`, "real watch player and transcript");
      await ev(`window.__autoScrollCalls=0;window.__originalScrollIntoView=Element.prototype.scrollIntoView;Element.prototype.scrollIntoView=function(...args){window.__autoScrollCalls++;return window.__originalScrollIntoView.apply(this,args)};window.scrollTo(0,0)`);
      await sleep(60);
      for (const position of [0,300]) {
        await ev(`window.scrollTo(0,${position})`); await sleep(60);
        const top=await ev(`window.scrollY`);
        const transcriptTop=await ev(`document.querySelector('.avt-tr').scrollTop`);
        for (const time of [8,24,4]) {
          await ev(`(()=>{const v=document.querySelector('video');v.currentTime=${time};v.dispatchEvent(new Event('timeupdate'))})()`);
          await until(`document.querySelector('.avt-tr button[aria-current=true]')?.textContent.includes('Fixture sentence ${Math.floor(time/.4)}.')`, "updated subtitle highlight");
          await sleep(60);
          assert.equal(await ev(`window.scrollY`),top,"page stays at the viewer's position");
          assert.equal(await ev(`document.querySelector('.avt-tr').scrollTop`),transcriptTop,"transcript does not auto-scroll");
        }
      }
      assert.equal(await ev(`window.__autoScrollCalls`),0,"no scrollIntoView calls during subtitle updates");
      const top=await ev(`window.scrollY`);
      await ev(`document.querySelectorAll('.avt-tr button')[35].click();document.querySelector('video').pause()`);
      await until(`document.querySelector('.avt-tr button[aria-current=true]')?.textContent.includes('Fixture sentence 35.')`,"tap-to-seek still updates the highlighted line");
      assert.equal(await ev(`Math.round(document.querySelector('video').currentTime)`),14);
      assert.equal(await ev(`window.scrollY`),top,"seeking does not move the page");
      await shot(`web-${device}-watch-no-autoscroll`);
      await ev(`Element.prototype.scrollIntoView=window.__originalScrollIntoView`);
    });
  }
  ws.close();
} finally { chrome.kill("SIGKILL"); srv.close(); }
let fail = 0;
for (const [s, n, m] of results) { console.log(`${s === "ok" ? "ok  " : "FAIL"} ${n}${m ? " :: " + m : ""}`); if (s !== "ok") fail++; }
console.log("screenshots:", shotsDir);
process.exit(fail || !results.length ? 1 : 0);
