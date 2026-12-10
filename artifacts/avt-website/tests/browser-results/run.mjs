import { build } from "vite";
import react from "@vitejs/plugin-react";
import tailwind from "@tailwindcss/vite";
import path from "node:path";
import http from "node:http";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFile, writeFile, mkdir } from "node:fs/promises";
const here = path.dirname(new URL(import.meta.url).pathname);
const root = path.resolve(here, "../../../..");
const out = "/tmp/avt-result-fixture";
const evidence = path.join(root, "generated-artifacts/result-redesign");
await build({ root: here, configFile: false, logLevel: "error", plugins: [react(), tailwind()],
  resolve: { alias: { "@clerk/react": path.resolve(here, "../browser-quote/clerk-stub.tsx"), "@": path.resolve(here, "../../src") } },
  build: { outDir: out, emptyOutDir: true, minify: false }, base: "/" });
const srv = http.createServer(async (req, res) => {
  try {
    const url = req.url.split("?")[0];
    const file = url.startsWith("/subtitle-samples/") ? path.join(root, "artifacts/avt-website/public", url)
      : url.startsWith("/fixture-preview-") ? path.join(evidence, "portrait", url.slice("/fixture-preview-".length).replace(".png", "-preview.png"))
      : url === "/fixture-frame.jpg" ? path.join(evidence, "portrait/frame.jpg")
      : url === "/fixture-media.mp4" ? path.join(evidence, "portrait/output.mp4")
      : path.join(out, url === "/" ? "index.html" : url);
    if (url === "/fixture-captions.vtt") { res.setHeader("Content-Type", "text/vtt"); res.end("WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nयह असंभव है।\n"); return; }
    res.setHeader("Content-Type", file.endsWith(".js") ? "text/javascript" : file.endsWith(".css") ? "text/css" : file.endsWith(".png") ? "image/png" : file.endsWith(".jpg") ? "image/jpeg" : file.endsWith(".mp4") ? "video/mp4" : "text/html");
    res.end(await readFile(file));
  } catch { res.statusCode = 404; res.end(); }
});
await new Promise(r => srv.listen(0, "127.0.0.1", r));
const url = `http://127.0.0.1:${srv.address().port}/`;
const port = 9717;
const chrome = spawn("chromium", ["--headless=new", "--no-sandbox", "--disable-gpu", `--remote-debugging-port=${port}`, `--user-data-dir=/tmp/avt-results-${process.pid}`, "about:blank"], { stdio: "ignore" });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let ws;
const results = [];
try {
  let target;
  for (let i = 0; i < 100 && !target; i++) { try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.type === "page"); } catch {} if (!target) await sleep(100); }
  assert.ok(target);
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise(r => ws.addEventListener("open", r, { once: true }));
  let id = 0; const pending = new Map();
  ws.addEventListener("message", e => { const m = JSON.parse(e.data); pending.get(m.id)?.(m); pending.delete(m.id); });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const n = ++id; const t = setTimeout(() => reject(Error(`Timeout ${method}`)), 20000);
    pending.set(n, m => { clearTimeout(t); m.error ? reject(Error(JSON.stringify(m.error))) : resolve(m.result); });
    ws.send(JSON.stringify({ id: n, method, params }));
  });
  const ev = async expression => {
    const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true, userGesture: true });
    if (r.exceptionDetails) throw Error(JSON.stringify(r.exceptionDetails));
    return r.result?.value;
  };
  const until = async (s, message) => { for (let i = 0; i < 100; i++) { if (await ev(`Boolean(${s})`)) return; await sleep(100); } throw Error(message); };
  const click = s => ev(`document.querySelector(${JSON.stringify(s)})?.click()`);
  const shot = async name => { await sleep(350); const r = await send("Page.captureScreenshot", { format: "png" }); await writeFile(path.join(evidence, `${name}.png`), Buffer.from(r.data, "base64")); };
  await mkdir(evidence, { recursive: true });
  for (const [device, width, height, mobile] of [["desktop", 1280, 950, false], ["phone", 390, 900, true], ["narrow", 320, 900, true]]) {
    // Headless Chromium has no physical mouse. Control only pointer capability;
    // viewport, screen, components and browser behaviour remain real.
    const mediaScript = await send("Page.addScriptToEvaluateOnNewDocument", { source: `{
      const original = window.matchMedia.bind(window);
      window.matchMedia = q => q.includes("pointer: fine") ? {matches:${!mobile},media:q,addEventListener(){},removeEventListener(){},addListener(){},removeListener(){}} : original(q);
    }` });
    await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile, screenWidth: width, screenHeight: height });
    await send("Emulation.setTouchEmulationEnabled", { enabled: mobile });
    await send("Page.navigate", { url });
    await until("!!document.querySelector('[data-testid=download-trigger]')", "result did not load");
    await ev(`{ const original = window.matchMedia.bind(window);
      window.matchMedia = q => q.includes("pointer: fine") ? {matches:${!mobile},media:q,addEventListener(){},removeEventListener(){},addListener(){},removeListener(){}} : original(q);
      window.dispatchEvent(new Event('resize')); }`);
    await until("document.querySelector('video')?.readyState >= 2", "video fixture not decoded");
    assert.equal(await ev("document.querySelectorAll('[data-testid=download-trigger]').length"), 1);
    assert.equal(await ev("!!document.querySelector('[aria-label=Audio]')"), true);
    assert.equal(await ev("document.documentElement.style.overscrollBehaviorY"), "none");
    await shot(`${device}-dub`);
    await click("[data-testid=download-trigger]");
    await until("!!document.querySelector('[role=menu]')", "download menu did not open");
    const menuState = await ev(`({ua:navigator.userAgent,mobile:navigator.userAgentData?.mobile,
      pointer:matchMedia('(pointer: fine) and (hover: hover)').matches,screen:[screen.width,screen.height],
      menu:document.querySelector('[role=menu]')?.textContent,ids:Array.from(document.querySelectorAll('[role=menuitem]')).map(x=>x.dataset.testid)})`);
    assert.equal(await ev("!!document.querySelector('[data-testid=download-srt]')"), !mobile, `desktop-only SRT ${JSON.stringify(menuState)}`);
    assert.equal(await ev("document.querySelectorAll('[role=menuitem]').length"), mobile ? 4 : 5);
    await shot(`${device}-download`);
    await click("[data-testid=change-style]");
    await until("document.querySelector('[role=dialog] [aria-label=Preview]') || document.querySelector('[role=dialog]')", "style missing");
    await until("document.querySelector('[role=dialog]')?.textContent.includes('POSITION') && !document.querySelector('[role=dialog]')?.textContent.includes('Loading a frame')", "frame not loaded");
    await until("getComputedStyle(document.querySelector('[data-testid=subtitle-sample] > div')).backgroundImage.includes('subtitle-samples')", "sample atlas not loaded");
    assert.equal(await ev("__results.log.frames"), 0, "style UI must not request a video frame");
    const imageSource = await ev("getComputedStyle(document.querySelector('[data-testid=subtitle-sample] > div')).backgroundImage");
    const sampleBounds = await ev("(()=>{const r=document.querySelector('[data-testid=subtitle-sample]').getBoundingClientRect(),v=document.querySelector('video');return {ratio:r.width/r.height,video:v.videoWidth/v.videoHeight}})()");
    assert.ok(Math.abs(sampleBounds.ratio-sampleBounds.video)<.01, `sample must match video shape: ${JSON.stringify(sampleBounds)}`);
    const positions = [];
    for (const size of ["Small", "Medium", "Large"]) {
      await ev(`Array.from(document.querySelectorAll('[role=radio]')).find(x=>x.textContent===${JSON.stringify(size)}).click()`);
      positions.push(await ev("getComputedStyle(document.querySelector('[data-testid=subtitle-sample] > div')).backgroundPosition"));
      await shot(`${device}-style-${size.toLowerCase()}`);
    }
    assert.equal(new Set(positions).size, 3, "all three samples must select different atlas cells");
    assert.equal(await ev("document.body.textContent.includes('Subtitles:')"), false, "large subtitles link must be absent");
    await ev("Array.from(document.querySelectorAll('[role=radio]')).find(x=>x.textContent==='Middle').click();Array.from(document.querySelectorAll('[role=radio]')).find(x=>x.textContent==='Large').click()");
    await until("Array.from(document.querySelectorAll('[role=radio][aria-checked=true]')).some(x=>x.textContent==='Large')", "size did not update");
    assert.equal(await ev("document.querySelectorAll('[role=radio][aria-checked=true]').length"), 2);
    assert.equal(await ev("getComputedStyle(document.querySelector('[data-testid=subtitle-sample] > div')).backgroundImage"), imageSource, "style taps must not fetch another image");
    assert.equal(await ev("__results.log.frames"), 0);
    await shot(`${device}-style`);
    await ev("Array.from(document.querySelectorAll('[role=dialog] button')).find(x=>/Use this style|Apply/.test(x.textContent)).click()");
    await until("__results.log.downloads > 0", "styled download did not finish");
    assert.deepEqual(await ev("__results.log.renders.at(-1)"), { position: "middle", size: "large" });
    await ev("__results.show('subtitles')");
    await until("!!document.querySelector('[data-testid=download-trigger]')", "subtitles result missing");
    assert.equal(await ev("!!document.querySelector('[aria-label=Audio]')"), false, "subtitles-only has no original toggle");
    await click("[data-testid=download-trigger]");
    await until("!!document.querySelector('[role=menu]')", "subtitles download menu did not open");
    assert.equal(await ev("!!document.querySelector('[data-testid=download-video]')"), false);
    await shot(`${device}-subtitles-menu`);
    await ev("__results.show('upload')");
    await until("!!document.querySelector('[data-testid=pair-to]')", "upload missing");
    assert.equal(await ev("getComputedStyle(document.querySelector('[data-testid=choose-file]')).backgroundColor"), "rgb(244, 166, 42)");
    await ev("__results.pick()");
    await until("__results.log.prepares===1 && Array.from(document.querySelectorAll('button')).some(x=>x.type==='submit'&&x.textContent==='Translate')", "automatic preparation did not settle");
    await click("[data-testid=pair-to] [role=combobox]");
    await until("!!document.querySelector('[role=listbox]')", "target options missing");
    await ev("Array.from(document.querySelectorAll('[role=option]')).find(x=>x.textContent.includes('Dogri')).click()");
    await until("__results.log.quotes >= 1 && Array.from(document.querySelectorAll('button')).some(x=>x.type==='submit'&&x.textContent==='Translate'&&!x.disabled)", "target-only quote did not finish");
    assert.equal(await ev("__results.log.prepares"), 1, "source detection ran twice");
    assert.equal(await ev("__results.log.jobs"), 0);
    assert.equal(await ev("(document.body.textContent.match(/You have/g)||[]).length"), 1, "duplicate balance");
    assert.equal(await ev("!!document.querySelector('[data-testid=subtitle-style-card]')"), true);
    assert.equal(await ev("/New voices|Keep original voices/.test(document.body.textContent)"), false);
    await shot(`${device}-translate-controls`);
    // A voiced target: show settings for subs-only and dub+subs, hide for plain dub.
    await click("[data-testid=pair-to] [role=combobox]");
    await until("!!document.querySelector('[role=listbox]')", "target options missing");
    await ev("Array.from(document.querySelectorAll('[role=option]')).find(x=>x.textContent.includes('Hindi')).click()");
    await until("document.querySelector('[data-testid=opt-dub]') && !document.querySelector('[data-testid=opt-dub]').disabled", "voiced target unavailable");
    await click("[data-testid=opt-dub]");
    await until("!!document.querySelector('[data-testid=also-subs]')", "dub options missing");
    await ev("if(document.querySelector('[data-testid=also-subs]').checked)document.querySelector('[data-testid=also-subs]').click()");
    await until("!document.querySelector('[data-testid=subtitle-style-card]')", "plain dub must hide style card");
    await click("[data-testid=also-subs]");
    await until("!!document.querySelector('[data-testid=subtitle-style-card]')", "dub+subs must show style card");
    await click("[data-testid=opt-subs-only]");
    await until("!!document.querySelector('[data-testid=subtitle-style-card]')", "subs-only must show style card");
    await click("[data-testid=pair-to] [role=combobox]");
    await until("!!document.querySelector('[role=listbox]')", "Sanskrit options missing");
    await ev("Array.from(document.querySelectorAll('[role=option]')).find(x=>x.textContent.includes('Sanskrit')).click()");
    const bounds = await ev("(()=>{const b=document.querySelector('[data-testid=pair-to] [role=combobox]');return {label:b.children[0].getBoundingClientRect().right,arrow:b.querySelector('svg').getBoundingClientRect().left,scroll:document.documentElement.scrollWidth,width:innerWidth}})()");
    assert.ok(bounds.label <= bounds.arrow, `language label overlaps arrow: ${JSON.stringify(bounds)}`);
    assert.ok(bounds.scroll <= bounds.width, "Translate page overflows at this width");
    await shot(`${device}-sanskrit-wrap`);
    results.push(`${device}: result/menu/style/export, subtitles-only toggle, SRT gating, single source detection, single balance passed`);
    await send("Page.removeScriptToEvaluateOnNewDocument", { identifier: mediaScript.identifier });
  }
  console.log(results.join("\n"));
  await writeFile(path.join(evidence, "browser-results.json"), JSON.stringify(results, null, 2));
} finally { ws?.close(); chrome.kill("SIGKILL"); await new Promise(r => srv.close(r)); }
