import { spawn } from "node:child_process";
import assert from "node:assert/strict";

const child = spawn("/repl/tools/bin/chromium", [
  "--headless", "--no-sandbox", "--disable-gpu", "--autoplay-policy=no-user-gesture-required",
  "--allow-file-access-from-files", "--remote-debugging-port=0",
  "--mute-audio",
  `--user-data-dir=/tmp/avt-codec-browser-${process.pid}`,
  new URL("./local-media-check.html", import.meta.url).href,
], { stdio: ["ignore", "ignore", "pipe"] });
let ws;
try {
  const devtools = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("Browser startup timed out")), 10000);
    child.stderr.on("data", data => {
      const match = data.toString().match(/DevTools listening on (ws:\/\/\S+)/);
      if (match) { clearTimeout(timeout); resolve(match[1]); }
    });
    child.on("error", reject);
  });
  const origin = new URL(devtools).origin.replace("ws:", "http:");
  const pages = await (await fetch(`${origin}/json/list`)).json();
  const page = pages.find(p => p.type === "page");
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise(resolve => ws.addEventListener("open", resolve, { once: true }));
  let next = 0;
  const pending = new Map();
  ws.addEventListener("message", event => {
    const result = JSON.parse(event.data);
    if (result.id && pending.has(result.id)) {
      const { resolve, reject } = pending.get(result.id);
      pending.delete(result.id);
      result.error ? reject(new Error(result.error.message)) : resolve(result.result);
    }
  });
  const call = (method, params) => new Promise((resolve, reject) => {
    const id = ++next; pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
  await call("Page.enable", {});
  const loadedPage = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("Verification page did not load")), 6000);
    const loaded = event => {
      if (JSON.parse(event.data).method !== "Page.loadEventFired") return;
      clearTimeout(timeout); ws.removeEventListener("message", loaded); resolve();
    };
    ws.addEventListener("message", loaded);
  });
  await call("Page.navigate", { url: new URL("./local-media-check.html", import.meta.url).href });
  await loadedPage;
  // Use real decoded video and media time, not mocked player events.
  const result = await call("Runtime.evaluate", {
    expression: `(${async function () {
      const video = document.querySelector("video");
      video.muted = true;
      const wait = (event) => new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error(event + " timed out")), 6000);
        video.addEventListener(event, () => { clearTimeout(timeout); resolve(); }, { once: true });
        video.addEventListener("error", () => { clearTimeout(timeout); reject(new Error("Media decode failed")); }, { once: true });
      });
      const load = async (src, time) => {
        const loaded = wait("loadedmetadata"); video.src = src; await loaded;
        const sought = wait("seeked"); video.currentTime = time; await sought;
        return { duration: video.duration, time: video.currentTime, paused: video.paused, width: video.videoWidth };
      };
      const translated = await load("file:///tmp/avt-local-result.mp4", 3);
      await video.play();
      const before = video.currentTime;
      await new Promise(resolve => setTimeout(resolve, 1500));
      video.pause();
      const playedUntil = video.currentTime;
      const frames = video.getVideoPlaybackQuality().totalVideoFrames;
      const original = await load("file:///tmp/avt-local-original.mp4", playedUntil);
      const back = await load("file:///tmp/avt-local-result.mp4", original.time);
      await video.play();
      const resumed = !video.paused;
      video.pause();
      return { translated, original, back, before, playedUntil, frames, resumed };
    }.toString()})()`,
    awaitPromise: true, returnByValue: true,
  });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.text);
  const checks = result.result.value;
  console.log(JSON.stringify(checks));
  assert(checks.translated.width > 0 && checks.original.width > 0);
  assert(checks.playedUntil > checks.before + 0.2, "Real playback time must advance");
  assert(Math.abs(checks.original.time - checks.playedUntil) < 0.1);
  assert(Math.abs(checks.back.time - checks.original.time) < 0.1);
  assert(checks.original.paused && checks.back.paused && checks.resumed);
  console.log(JSON.stringify({ passed: true, ...checks }));
} finally {
  ws?.close();
  child.kill("SIGTERM");
}
