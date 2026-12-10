// Real components and Chromium interactions; isolated auth/API fixtures only.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const require = createRequire(path.join(root, "artifacts/api-server/package.json"));
const { build } = require("esbuild");
const directory = path.join(root, "generated-artifacts/partial-cancellation");
await mkdir(directory, { recursive: true });
const bundle = await build({
  stdin: { resolveDir: path.join(root, "artifacts/avt-website"), loader: "tsx", contents: `
    import React from 'react'; import {createRoot} from 'react-dom/client';
    import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
    import ActiveJob from './src/components/translate/ActiveJob';
    const id='f'.repeat(32), qc=new QueryClient({defaultOptions:{queries:{retryDelay:0}}});
    const initial={job_id:id,filename:'Cancellation UI regression.mp4',target_lang:'ml',source_lang:'en',detected_language:'en',duration_sec:180,minutes:4,stage:'extracting',progress:.02,created_at:Date.now()/1000-21600,expires_at:null,error:null,transcript:[],correction_used:false,watched:false,add_subtitles:true};
    window.fixture={job:{...initial},failed:false,posts:0,unlimited:false,
      api:async (url,init={})=>{
        if(url.endsWith('/stop-quote'))return {completedDurationSec:61,consumedMinutes:window.fixture.unlimited?0:2,releasedMinutes:window.fixture.unlimited?0:2,billingExempt:window.fixture.unlimited};
        if(init.method==='POST'&&url.endsWith('/stop')){
          window.fixture.posts++;window.fixture.failed=false;
          window.fixture.job={...window.fixture.job,stop_requested:true};
          return {accepted:true,job:window.fixture.job};
        }
        if(init.method==='POST')throw Error('Unexpected mutation');
        if(window.fixture.failed)throw Object.assign(Error('Temporary server failure'),{status:503});
        return window.fixture.job;
      },
      fail(){this.failed=true;return qc.invalidateQueries({queryKey:['active-job','fixture',id]});},
      reset(){this.failed=false;this.job={...initial};return qc.invalidateQueries({queryKey:['active-job','fixture',id]});},
       dubbing(){this.job={...initial,stage:'dubbing',progress:.55,completed_duration_sec:61,source_duration_sec:180};return qc.invalidateQueries({queryKey:['active-job','fixture',id]});},
       finish(empty=false,full=false){
         this.failed=false;this.job={...this.job,stage:empty?'failed':'done',progress:empty?.02:1,partial:true,source_duration_sec:180,consumed_minutes:this.unlimited?0:empty?0:2,released_minutes:this.unlimited?0:empty?4:2,completed_duration_sec:empty?0:full?180:61,duration_sec:empty?0:full?180:61,expires_at:Date.now()/1000+3600,error:empty?'Translation cancelled before any translated portion was ready.':null};
        return qc.invalidateQueries({queryKey:['active-job','fixture',id]});
      }
    };
    createRoot(document.getElementById('root')).render(<QueryClientProvider client={qc}><ActiveJob id={id} onClear={()=>{}}/></QueryClientProvider>);
  ` },
  tsconfig: path.join(root, "artifacts/avt-website/tsconfig.json"),
  bundle: true, write: false, minify: true, jsx: "automatic", platform: "browser",
  plugins: [{ name: "isolated-auth-api", setup(p) {
    p.onResolve({ filter: /^@clerk\/react$/ }, () => ({ path: "auth", namespace: "fixture" }));
    p.onResolve({ filter: /^@\/lib\/api$/ }, () => ({ path: "api", namespace: "fixture" }));
    p.onLoad({ filter: /.*/, namespace: "fixture" }, a => ({ contents: a.path === "auth"
      ? "export const useAuth=()=>({userId:'fixture'});"
      : "export const useApi=()=>({api:window.fixture.api,token:async()=>null});" }));
  } }],
});
const css = await (await fetch("http://127.0.0.1:25769/website/src/index.css", { headers: { Accept: "text/css" } })).text();
await writeFile(path.join(directory, "fixture.html"), `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Cancellation UI fixture</title><style>${css}</style></head><body style="margin:20px"><div id="root"></div><script>${bundle.outputFiles[0].text.replaceAll("</script", "<\\/script")}</script></body></html>`);
const child = spawn("/repl/tools/bin/chromium", ["--headless", "--no-sandbox", "--disable-gpu",
  "--allow-file-access-from-files", "--remote-debugging-port=0",
  `--user-data-dir=/tmp/partial-stop-browser-${process.pid}`, "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
let ws;
try {
  const endpoint = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error("Chromium startup timeout")), 10000);
    child.stderr.on("data", d => { const m = d.toString().match(/DevTools listening on (ws:\/\/\S+)/); if (m) { clearTimeout(timer); resolve(m[1]); } });
    child.on("error", reject);
  });
  const pages = await (await fetch(new URL(endpoint).origin.replace("ws:", "http:") + "/json/list")).json();
  ws = new WebSocket(pages.find(p => p.type === "page").webSocketDebuggerUrl);
  await new Promise(resolve => ws.addEventListener("open", resolve, { once: true }));
  let serial = 0;
  const pending = new Map();
  ws.addEventListener("message", e => { const r = JSON.parse(e.data); if (r.id && pending.has(r.id)) { const p = pending.get(r.id); pending.delete(r.id); r.error ? p.reject(Error(r.error.message)) : p.resolve(r.result); } });
  const call = (method, params = {}) => new Promise((resolve, reject) => { const id = ++serial; pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params })); });
  await call("Page.enable");
  await call("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  const loaded = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error("Fixture page load timeout")), 20000);
    const listener = e => {
      if (JSON.parse(e.data).method === "Page.loadEventFired") {
        clearTimeout(timer); ws.removeEventListener("message", listener); resolve();
      }
    };
    ws.addEventListener("message", listener);
  });
  await call("Page.navigate", { url: new URL("file://" + path.join(directory, "fixture.html")).href });
  await loaded;
  const result = await call("Runtime.evaluate", { awaitPromise: true, returnByValue: true, expression: `(${async function () {
    const wait = async test => { for (let i = 0; i < 150; i++) { if (test()) return; await new Promise(r => setTimeout(r, 100)); } throw Error("UI expectation timed out: " + document.body.innerText); };
    const has = s => document.body.innerText.includes(s);
    const click = text => { const b = [...document.querySelectorAll("button")].find(b => b.textContent.trim() === text); if (!b) throw Error("Missing button: " + text); b.click(); };
    await wait(() => has("Preparing your file"));
    await window.fixture.dubbing();
    await wait(() => has("Translated through 1:01 of 3:00"));
    if (document.querySelector('[role="progressbar"]').getAttribute("aria-valuenow") !== "33") throw Error("Processing percentage incorrectly determines video cutoff");
    await window.fixture.fail();
    await wait(() => has("could not check"));
    if (has("Running for") || has("Working out the time left") || document.title.includes("Translating")) throw Error("Stale running status remains");
    click("Cancel translation");
    await wait(() => document.querySelector('[role="alertdialog"]'));
    const bounds = document.querySelector('[role="alertdialog"]').getBoundingClientRect();
    if (bounds.left < 0 || bounds.right > innerWidth) throw Error("Mobile dialog overflows");
    await wait(() => has("About 2 minutes will be charged; 2 released."));
    if (document.querySelector('[role="alertdialog"]').innerText.length > 220) throw Error("Confirmation is too verbose");
    click("Cancel");
    await wait(() => !document.querySelector('[role="alertdialog"]'));
    if (window.fixture.posts !== 0) throw Error("Keep translating cancelled");
    click("Cancel translation");
    await wait(() => document.querySelector('[role="alertdialog"]'));
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await wait(() => !document.querySelector('[role="alertdialog"]'));
    if (window.fixture.posts !== 0) throw Error("Escape cancelled");
    click("Cancel translation");
    await wait(() => document.querySelector('[role="alertdialog"]'));
    await wait(() => [...document.querySelectorAll("button")].some(b => b.textContent === "Okay" && !b.disabled));
    click("Okay");
    await wait(() => has("Cancellation requested"));
    if (window.fixture.posts !== 1 || has("Running for")) throw Error("Cancellation state or mutation count incorrect");
    await window.fixture.finish();
    await wait(() => has("2 minutes consumed, 2 minutes released") && has("Watch it now"));
    const positive = document.body.innerText;
    window.fixture.unlimited = true;
    await window.fixture.finish();
    await wait(() => has("No minutes charged."));
    if (has("0 minutes consumed") || has("0 minutes released")) throw Error("Misleading free-account zero summary");
    const free = document.body.innerText;
    await window.fixture.finish(false,true);
    await wait(() => has("Full video finished"));
    await window.fixture.reset();
    await wait(() => has("Preparing your file"));
    click("Cancel translation");
    await wait(() => has("This is a free translation; no credits will be charged."));
    click("Cancel");
    await wait(() => !document.querySelector('[role="alertdialog"]'));
    window.fixture.unlimited = false;
    await window.fixture.finish(true);
    await wait(() => has("0 minutes consumed, 4 minutes released"));
    if (has("Watch it now")) throw Error("Empty cancellation offers a nonexistent video");
    if (document.documentElement.scrollWidth > innerWidth) throw Error("Mobile page overflows");
    return { positive, free, empty: document.body.innerText, stopPosts: window.fixture.posts, mobileDialogFits: true };
  }} )()` });
  if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description ?? "Browser assertion failed");
  assert.equal(result.result.value.stopPosts, 1);
  const screenshot = await call("Page.captureScreenshot", { format: "jpeg", quality: 75 });
  await writeFile(path.join(directory, "empty-result.jpg"), Buffer.from(screenshot.data, "base64"));
  console.log(JSON.stringify(result.result.value, null, 2));
  console.log("Real Chromium fixture UI checks passed; auth/API are isolated, not a signed-in production test.");
} finally { if (ws) ws.close(); child.kill("SIGTERM"); }
