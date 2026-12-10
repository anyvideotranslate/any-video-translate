// Real UploadForm + real generated file bytes. Auth/API/provider calls are isolated fixtures.
import { build } from "vite";
import react from "@vitejs/plugin-react";
import tailwind from "@tailwindcss/vite";
import path from "node:path";
import http from "node:http";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { readFile, writeFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
const here = path.dirname(new URL(import.meta.url).pathname);
const temp = await mkdtemp(path.join(tmpdir(), "avt-audio-ui-"));
const out = path.join(temp, "dist");
const shots = path.resolve(here, "../../../../generated-artifacts/audio-tracks-review");
const formats = [
  ["voice.m4a", ["-c:a", "aac"], false, true],
  ["voice.mp3", ["-c:a", "libmp3lame"], false, true],
  ["whatsapp.opus", ["-c:a", "libopus"], false, true],
  ["audio-only.mp4", ["-c:a", "aac"], false, true],
  ["video.mp4", ["-c:v", "libx264", "-c:a", "aac", "-shortest"], true, true],
  ["silent-video.mp4", ["-c:v", "libx264", "-an"], true, false],
];
for (const [name, opts, video, audio] of formats) {
  const inputs = video ? ["-f", "lavfi", "-i", "color=s=64x64:d=2"] : [];
  if (audio) inputs.push("-f", "lavfi", "-i", "sine=duration=2");
  execFileSync("ffmpeg", ["-v", "error", ...inputs, ...opts, path.join(temp, name)]);
}
await build({ root: here, logLevel: "error", configFile: false, plugins: [react(), tailwind()], base: "./",
  resolve: { alias: { "@clerk/react": path.join(here, "clerk-stub.tsx"), "@": path.resolve(here, "../../src") } },
  build: { outDir: out, emptyOutDir: true } });
const srv = http.createServer(async (q, s) => {
  try {
    const p = path.join(out, q.url === "/" ? "index.html" : q.url.split("?")[0]);
    s.setHeader("Content-Type", p.endsWith(".js") ? "text/javascript" : p.endsWith(".css") ? "text/css" : "text/html");
    s.end(await readFile(p));
  } catch { s.statusCode = 404; s.end(); }
});
await new Promise(r => srv.listen(0, "127.0.0.1", r));
const port = 9973;
const chrome = spawn("chromium", ["--headless=new", "--no-sandbox", "--disable-gpu",
  `--remote-debugging-port=${port}`, `--user-data-dir=${temp}/chrome`, "about:blank"], { stdio: "ignore" });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let ws;
try {
  let target;
  for (let i = 0; i < 100 && !target; i++) {
    try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.type === "page"); }
    catch { await sleep(100); }
  }
  assert.ok(target, "Chromium ready");
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise(r => ws.addEventListener("open", r, { once: true }));
  let id = 0; const pending = new Map();
  ws.addEventListener("message", e => { const m = JSON.parse(e.data); pending.get(m.id)?.(m); pending.delete(m.id); });
  const send = (method, params = {}) => new Promise(r => { const n = ++id; pending.set(n, r); ws.send(JSON.stringify({ id: n, method, params })); });
  const ev = async expression => {
    const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.result?.exceptionDetails) throw Error(JSON.stringify(r.result.exceptionDetails));
    return r.result.result.value;
  };
  const until = async expression => {
    for (let i = 0; i < 150; i++) { if (await ev(expression)) return; await sleep(100); }
    throw Error(`Timed out: ${expression}\n${await ev("document.body.innerText")}`);
  };
  const btn = "document.querySelector('button[type=submit]')";
  const has = tid => `!!document.querySelector('[data-testid=${tid}]')`;
  await mkdir(shots, { recursive: true });
  for (const [width, height, device] of [[1280, 1050, "desktop"], [390, 1200, "mobile"]]) {
    await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: device === "mobile" });
    await send("Page.navigate", { url: `http://127.0.0.1:${srv.address().port}/` });
    await until("document.getElementById('out')?.textContent === 'READY'");
    for (const [name, , video, audio] of formats) {
      const b64 = (await readFile(path.join(temp, name))).toString("base64");
      await ev(`__q.pickFile(${JSON.stringify(name)},${JSON.stringify(b64)},${JSON.stringify({ has_video: video, has_audio: audio })})`);
      await until(`document.body.innerText.includes(${JSON.stringify(name)}) && __q.log.stages > 0`);
      if (!video) {
        await until(`${has("opt-dub")} && !${has("opt-subs-only")} && !${has("also-subs")} && ${has("original-sound")}`);
        assert.ok(await ev("document.body.innerText.includes('Audio file: subtitles aren’t available.')"));
        await until(`${btn} && !${btn}.disabled`);
        await ev(`${btn}.click()`);
        await until(`${btn}?.textContent === 'Translate' && !${btn}.disabled`);
        const body = await ev("__q.log.prepares.at(-1)");
        assert.equal(body.add_subtitles, undefined, name);
        assert.equal(body.subtitles_only, undefined, name);
      } else if (audio) {
        await until(`${has("opt-subs-only")} && ${has("also-subs")}`);
        assert.ok(!(await ev("document.body.innerText.includes('Audio file: subtitles aren’t available.')")));
        await ev("document.querySelector('[data-testid=opt-subs-only]').click()");
        await until("document.querySelector('[data-testid=opt-subs-only]').getAttribute('aria-checked') === 'true'");
        await ev("document.querySelector('[data-testid=opt-dub]').click()");
      } else {
        await until("document.body.innerText.includes('This video has no speech to translate')");
        assert.equal(await ev(`${btn}.disabled`), true);
      }
      const r = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
      await writeFile(path.join(shots, `web-${device}-${name.replaceAll(".", "-")}.png`), Buffer.from(r.result.data, "base64"));
      console.log(`ok ${device}: ${name}`);
    }
    // Switch directly from audio to video; all subtitle options must return.
    const audio = (await readFile(path.join(temp, "audio-only.mp4"))).toString("base64");
    const video = (await readFile(path.join(temp, "video.mp4"))).toString("base64");
    await ev(`__q.pickFile('audio-only.mp4','${audio}',{has_video:false,has_audio:true})`);
    await until(`!${has("opt-subs-only")}`);
    await ev(`__q.pickFile('video.mp4','${video}',{has_video:true,has_audio:true})`);
    await until(`${has("opt-subs-only")} && ${has("also-subs")}`);
    // A deliberate disagreement proves that the server wins over local content.
    await ev(`__q.pickFile('server-override.mp4','${audio}',{has_video:true,has_audio:true})`);
    await until(`document.body.innerText.includes('server-override.mp4') && ${has("opt-subs-only")} && ${has("also-subs")}`);
    assert.equal(await ev("__q.log.jobs"), 0);
    console.log(`ok ${device}: audio→video reset, server override, no translation charges`);
  }
} finally {
  ws?.close(); chrome.kill("SIGKILL"); srv.close(); await rm(temp, { recursive: true, force: true });
}
console.log(`Screenshots: ${shots}`);
