// Builds the isolated fixture and runs it in headless Chromium. No app auth involved; network fully mocked.
import { build } from "vite";
import react from "@vitejs/plugin-react";
import tailwind from "@tailwindcss/vite";
import path from "node:path";
import http from "node:http";
import { readFile, writeFile, mkdir } from "node:fs/promises";
const here = path.dirname(new URL(import.meta.url).pathname);
const out = "/tmp/avt-uploadform-fixture";
await build({ root: here, logLevel: "error", configFile: false, plugins: [react(), tailwind()], base: "./",
  resolve: { alias: { "@clerk/react": path.join(here, "clerk-stub.ts"), "@": path.resolve(here, "../../src") } },
  build: { outDir: out, emptyOutDir: true, minify: false } });
const srv = http.createServer(async (q, s) => { try { const p = path.join(out, q.url === "/" ? "index.html" : q.url); const b = await readFile(p); s.setHeader("Content-Type", p.endsWith(".js") ? "text/javascript" : p.endsWith(".css") ? "text/css" : "text/html"); s.end(b); } catch { s.statusCode = 404; s.end(); } });
await new Promise((r) => srv.listen(0, "127.0.0.1", r));
const url = `http://127.0.0.1:${srv.address().port}/`;
import { spawn } from "node:child_process";
const port = 9300 + Math.floor(Math.random() * 500);
const chrome = spawn("chromium", ["--headless=new", "--no-sandbox", "--disable-gpu", `--remote-debugging-port=${port}`, `--user-data-dir=/tmp/avt-fixture-profile-${port}`, "about:blank"], { stdio: "ignore" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let res;
try {
  let target;
  for (let i = 0; i < 100 && !target; i++) { try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === "page"); } catch { await sleep(200); } }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));
  let id = 0; const pending = new Map(); const browserErrors = [];
  ws.addEventListener("message", (e) => { const m = JSON.parse(e.data); pending.get(m.id)?.(m); if (m.method === "Runtime.exceptionThrown") browserErrors.push(m.params.exceptionDetails); });
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  await send("Runtime.enable");
  await send("Page.navigate", { url });
  for (let i = 0; i < 300; i++) {
    await sleep(300);
    const r = await send("Runtime.evaluate", { expression: "document.getElementById('out')?.textContent || ''", returnByValue: true });
    const t = r.result?.result?.value ?? "";
    if (t.startsWith("RESULTS ")) { res = JSON.parse(t.slice(8)); break; }
  }
  if (res && Object.values(res).every(v => v === "ok")) {
    const output = path.resolve(here, "../../../../generated-artifacts/translate-flow-review");
    await mkdir(output, { recursive: true });
    const evaluate = async expression => {
      const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (result.result?.exceptionDetails) throw Error(JSON.stringify({ evaluate: result.result.exceptionDetails, browserErrors }));
    };
    for (const [width, height, device] of [[1280, 1000, "desktop"], [390, 1100, "mobile"]]) {
      await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: device === "mobile" });
      await evaluate("document.getElementById('out').style.display = 'none'");
      for (const [method, label] of [["select", "step1"], ["cost", "step2"], ["finished", "player"]]) {
        await evaluate(`__review.${method}()`);
        await sleep(300);
        const image = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
        await writeFile(path.join(output, `web-${device}-${label}.png`), Buffer.from(image.result.data, "base64"));
      }
    }
    console.log("Real web components: desktop/mobile cost, first-file notice, and automatic player verified with mocked APIs.");
  }
  ws.close();
} finally { chrome.kill("SIGKILL"); srv.close(); }
if (!res) { console.error("fixture did not finish"); process.exit(1); }
let fail = 0;
for (const [k, v] of Object.entries(res)) { console.log(`${v === "ok" ? "ok  " : "FAIL"} ${k}${v === "ok" ? "" : " :: " + v}`); if (v !== "ok") fail++; }
process.exit(fail ? 1 : 0);
