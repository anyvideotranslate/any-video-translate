// Exercise the real development homepage with controlled Audio events.
// Only sample playback is stubbed; the page, React state and timers are real.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";

const domain = process.env.REPLIT_DEV_DOMAIN;
if (!domain) throw Error("Development domain is required");
const url = `https://${domain}:3000/`;
const port = 9667;
const chrome = spawn("chromium", ["--headless=new", "--no-sandbox", "--disable-gpu",
  `--remote-debugging-port=${port}`, `--user-data-dir=/tmp/avt-cycle-${process.pid}`, "about:blank"],
  { stdio: "ignore" });
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const results = [];
let ws;
try {
  let target;
  for (let i = 0; i < 80 && !target; i++) {
    try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.type === "page"); }
    catch { await sleep(200); }
  }
  assert.ok(target, "Chromium must start");
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise(resolve => ws.addEventListener("open", resolve, { once: true }));
  let id = 0;
  const pending = new Map();
  ws.addEventListener("message", event => {
    const message = JSON.parse(event.data);
    if (message.id) { pending.get(message.id)?.(message); pending.delete(message.id); }
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const requestId = ++id;
    const timer = setTimeout(() => reject(Error(`Browser command timed out: ${method}`)), 20000);
    pending.set(requestId, response => { clearTimeout(timer); response.error ? reject(Error(response.error.message)) : resolve(response.result); });
    ws.send(JSON.stringify({ id: requestId, method, params }));
  });
  const evaluate = async expression => {
    const result = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw Error(JSON.stringify(result.exceptionDetails));
    return result.result?.value;
  };
  const selected = () => evaluate("document.querySelector('[data-testid=\"homepage-language-chip\"][aria-selected=\"true\"]')?.id");
  const clickPlay = () => evaluate("document.querySelector('[data-testid=\"homepage-demo-play\"]').click()");
  const audioStub = `window.Audio = class {
    constructor() { window.__sampleAudio = this; }
    play() { queueMicrotask(() => this.onplaying?.()); return Promise.resolve(); }
    pause() {} removeAttribute() {} load() {}
  };`;
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Page.addScriptToEvaluateOnNewDocument", { source: audioStub });
  for (const [width, height, device] of [[1280, 900, "desktop"], [390, 844, "mobile"]]) {
    await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: device === "mobile" });
    await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "no-preference" }] });
    await send("Page.navigate", { url });
    for (let i = 0; i < 100; i++) {
      if (await evaluate("!!document.querySelector('[data-testid=\"homepage-demo-play\"]') && !!window.__REACT_DEVTOOLS_GLOBAL_HOOK__") || await evaluate("!!document.querySelector('[data-testid=\"homepage-demo-play\"]')")) break;
      await sleep(200);
    }
    // Wait for hydration, then deliberately pick a known sample.
    await sleep(1000);
    await evaluate("document.querySelector('[data-testid=\"homepage-language-chip\"]').click()");
    await sleep(100);
    const manual = await selected();
    await sleep(4300);
    assert.equal(await selected(), manual, `${device}: manual tap must pause about five seconds`);
    await sleep(1050);
    assert.notEqual(await selected(), manual, `${device}: manual tap must not stop cycling permanently`);
    results.push(`${device}: chip tap resumes after five seconds`);

    await clickPlay(); await sleep(100);
    const playing = await selected();
    await sleep(2200);
    assert.equal(await selected(), playing, `${device}: no cycling during playback`);
    await evaluate("window.__sampleAudio.onended()");
    await sleep(1000);
    assert.equal(await selected(), playing, `${device}: no immediate jump after audio ends`);
    await sleep(850);
    assert.notEqual(await selected(), playing, `${device}: resume 1–2 seconds after ended`);
    results.push(`${device}: playback pauses and ended resumes after 1.5 seconds`);

    await clickPlay(); await sleep(100);
    const stopped = await selected();
    await clickPlay();
    await sleep(1850);
    assert.notEqual(await selected(), stopped, `${device}: stopping audio resumes cycling`);
    results.push(`${device}: explicit stop resumes cycling`);

    await clickPlay(); await sleep(100);
    const failed = await selected();
    await evaluate("window.__sampleAudio.onerror()");
    await sleep(1850);
    assert.notEqual(await selected(), failed, `${device}: audio error must not latch cycling off`);
    results.push(`${device}: audio error resumes cycling`);

    await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    await sleep(100);
    const reduced = await selected();
    await sleep(2200);
    assert.equal(await selected(), reduced, `${device}: respect reduced motion`);
    results.push(`${device}: reduced-motion preference respected`);
  }
  await mkdir("generated-artifacts/indian-preview-fix", { recursive: true });
  await writeFile("generated-artifacts/indian-preview-fix/homepage-browser.json", JSON.stringify({ passed: true, url, results }, null, 2));
  console.log(results.join("\n"));
} finally {
  ws?.close();
  chrome.kill("SIGKILL");
}
