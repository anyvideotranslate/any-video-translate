// Builds the isolated failure fixture, runs it in headless Chromium, and saves screenshots. Network fully mocked.
import { build } from "vite";
import react from "@vitejs/plugin-react";
import tailwind from "@tailwindcss/vite";
import path from "node:path";
import http from "node:http";
import { spawn } from "node:child_process";
import { readFile, writeFile, mkdir } from "node:fs/promises";
const here = path.dirname(new URL(import.meta.url).pathname);
const out = "/tmp/avt-failure-fixture";
await build({ root: here, logLevel: "error", configFile: false, plugins: [react(), tailwind()], base: "./",
  resolve: { alias: { "@clerk/react": path.join(here, "../clerk-stub.ts"), "@": path.resolve(here, "../../../src") } },
  build: { outDir: out, emptyOutDir: true, minify: false } });
const srv = http.createServer(async (q, s) => { try { const p = path.join(out, q.url === "/" ? "index.html" : q.url); s.setHeader("Content-Type", p.endsWith(".js") ? "text/javascript" : p.endsWith(".css") ? "text/css" : "text/html"); s.end(await readFile(p)); } catch { s.statusCode = 404; s.end(); } });
await new Promise((r) => srv.listen(0, "127.0.0.1", r));
const url = `http://127.0.0.1:${srv.address().port}/`;
const port = 9800 + Math.floor(Math.random() * 400);
const chrome = spawn("chromium", ["--headless=new", "--no-sandbox", "--disable-gpu", `--remote-debugging-port=${port}`, `--user-data-dir=/tmp/avt-failure-profile-${port}`, "about:blank"], { stdio: "ignore" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let res;
try {
  let target;
  for (let i = 0; i < 100 && !target; i++) { try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === "page"); } catch { await sleep(200); } }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));
  let id = 0; const pending = new Map();
  ws.addEventListener("message", (e) => { const m = JSON.parse(e.data); pending.get(m.id)?.(m); });
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  await send("Page.navigate", { url });
  for (let i = 0; i < 200 && !res; i++) {
    await sleep(300);
    const t = (await send("Runtime.evaluate", { expression: "document.getElementById('out')?.textContent || ''", returnByValue: true })).result?.result?.value ?? "";
    if (t.startsWith("RESULTS ")) res = JSON.parse(t.slice(8));
  }
  if (res && Object.values(res).every((v) => v === "ok")) {
    const dir = path.resolve(here, "../../../../../generated-artifacts/translation-failure");
    await mkdir(dir, { recursive: true });
    for (const [w, h, d] of [[1280, 900, "desktop"], [390, 1100, "mobile"]]) {
      await send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: d === "mobile" });
      await send("Runtime.evaluate", { expression: "document.getElementById('out').style.display='none'" });
      for (const k of ["released", "checking", "retryError", "library", "mediaGone"]) {
        await send("Runtime.evaluate", { expression: `__review.${k}()`, awaitPromise: true });
        await sleep(300);
        const img = await send("Page.captureScreenshot", { format: "png" });
        await writeFile(path.join(dir, `web-${d}-${k}.png`), Buffer.from(img.result.data, "base64"));
      }
    }
    console.log("Screenshots in generated-artifacts/translation-failure");
  }
  ws.close();
} finally { chrome.kill("SIGKILL"); srv.close(); }
if (!res) { console.error("fixture did not finish"); process.exit(1); }
let fail = 0;
for (const [k, v] of Object.entries(res)) { console.log(`${v === "ok" ? "ok  " : "FAIL"} ${k}${v === "ok" ? "" : " :: " + v}`); if (v !== "ok") fail++; }
process.exit(fail ? 1 : 0);
