// Fixture preview of the real Minutes page, header balance and UploadForm cost step.
// Real components and Chromium; only Clerk, the API hook, pricing fetch, uploads and duration
// reading are replaced in this isolated bundle. The app build and its auth are untouched.
// Every number and history row below is example data, labelled on screen as a fixture preview.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const require = createRequire(path.join(root, "artifacts/api-server/package.json"));
const { build } = require("esbuild");
const directory = path.join(root, "generated-artifacts/minutes-ui");
await mkdir(directory, { recursive: true });
const translatePage = await readFile(path.join(root, "artifacts/avt-website/src/pages/translate.tsx"), "utf8");
assert.doesNotMatch(translatePage, /free minutes for eligible new accounts|Checking welcome minutes\.\.\./, "No default welcome banner above the upload widget");

const bundle = await build({
  stdin: { resolveDir: path.join(root, "artifacts/avt-website"), loader: "tsx", contents: `
    import React from 'react'; import {createRoot} from 'react-dom/client';
    import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
    import Minutes from './src/pages/minutes';
    import UploadForm from './src/components/translate/UploadForm';
    import { AppShell } from './src/components/translate/AuthGate';
    const rows=[
      {date:'2025-03-14T10:12:00Z',description:'Example: 60 minutes pack',minutes:60,status:'Completed',reference:'AVT-3F9A2C'},
      {date:'2025-03-14T10:20:00Z',description:'Example: translation into Hindi',minutes:-2,status:'Completed',reference:'AVT-7B01E4'},
      {date:'2025-03-13T18:02:00Z',description:'Refund · Example: meeting.mp4',minutes:4,status:'Refunded',reference:'AVT-A44D108899AA'},
      {date:'2025-03-12T09:41:00Z',description:'Example: failed-call.mp4',minutes:0,status:'Failed',reference:'AVT-0C5E9BBBBCCC'},
    ];
    const F=window.fixture={view:'minutes',available:47,history:'rows',posts:0,
      api:async(url,init={})=>{
        if(url==='/api/credits/web-starter')return {};
        if(url==='/api/credits')return {balance:F.available,reserved:0,available:F.available};
        if(url==='/api/credits/history'){
          if(F.history==='error')throw Object.assign(Error('Example history error'),{status:503});
          if(F.history==='malformed')return {items:[{date:'x',minutes:'2'}],purchaseHistoryAvailable:true};
          if(F.history==='empty')return {items:[],purchaseHistoryAvailable:false};
          return {items:rows,purchaseHistoryAvailable:true};
        }
        if(url==='/api/web/quote')return {minutes:2,available:F.available,unlimited:false,can_translate:F.available>=2};
        if(url==='/api/translation/upload-intents'){F.posts++;throw Error('Fixture: translation must not start');}
        throw Error('Unexpected fixture request '+url);
      },
      render(){
        const qc=new QueryClient({defaultOptions:{queries:{retry:false,retryDelay:0}}});
        const banner=<div style={{padding:'6px 10px',textAlign:'center',fontSize:12,background:'#24173A',color:'#FAF6F0'}}>Fixture preview · example balance, prices and history · no real account or purchase</div>;
        const file=new File([new Uint8Array(2048)],'Example family-call.mp4',{type:'video/mp4'});
        const langs=[{code:'hi',name:'Hindi',native:'Hindi',region:'India',voiceAvailable:true}];
        const Upload=()=>{const [f,setF]=React.useState(file);return <AppShell><UploadForm credits={{available:F.available}} langs={langs} file={f} setFile={setF} onStarted={()=>{}} onUploading={()=>{}}/></AppShell>;};
        F.root?.unmount(); F.root=createRoot(document.getElementById('root'));
        F.root.render(<QueryClientProvider client={qc}>{banner}{F.view==='minutes'?<Minutes/>:<Upload/>}</QueryClientProvider>);
      }
    };
    const realFetch=window.fetch;
    window.fetch=async(u,i)=>{
      if(String(u)==='/api/pricing')return new Response(JSON.stringify({source:'fixture',country:'US',currency:'USD',message:'Example prices for a fixture preview.',packs:[
        {id:'p15',minutes:15,amount:3.99,currency:'USD'},{id:'p60',minutes:60,amount:9.99,currency:'USD'},
        {id:'p150',minutes:150,amount:19.99,currency:'USD'},{id:'p400',minutes:400,amount:44.99,currency:'USD'}]}),{status:200});
      if(String(u).startsWith('/api/'))return new Response('{}',{status:204});
      return realFetch(u,i);
    };
    // Background upload never leaves the page.
    window.XMLHttpRequest=class{upload={};open(){}setRequestHeader(){}abort(){}send(){setTimeout(()=>{this.status=200;this.responseText=JSON.stringify({preview_id:'fixture-preview',duration_sec:108});this.onload&&this.onload();},50);}};
    F.render();
  ` },
  tsconfig: path.join(root, "artifacts/avt-website/tsconfig.json"),
  bundle: true, write: false, minify: true, jsx: "automatic", platform: "browser",
  define: { "import.meta.env.BASE_URL": '"/"', "import.meta.env.VITE_MARKETING_ONLY": '""' },
  plugins: [{ name: "isolated-auth-api", setup(p) {
    p.onResolve({ filter: /^@clerk\/react$/ }, () => ({ path: "auth", namespace: "fixture" }));
    p.onResolve({ filter: /^@\/lib\/api$/ }, () => ({ path: "api", namespace: "fixture" }));
    p.onResolve({ filter: /^@\/lib\/mp4-duration$/ }, () => ({ path: "dur", namespace: "fixture" }));
    p.onLoad({ filter: /.*/, namespace: "fixture" }, a => ({ loader: "tsx", resolveDir: path.join(root, "artifacts/avt-website"), contents: a.path === "auth"
      ? `import React from 'react';
         export const useAuth=()=>({isLoaded:true,isSignedIn:true,userId:'fixture-user',getToken:async()=>null});
         const UB=()=><span data-testid="fixture-user-button" aria-label="Account" style={{width:38,height:38,borderRadius:19,background:'#24173A',color:'#FAF6F0',display:'inline-flex',alignItems:'center',justifyContent:'center',fontWeight:700}}>F</span>;
         UB.MenuItems=()=>null; UB.Link=()=>null; export const UserButton=UB;`
      : a.path === "api"
        ? "export class ApiError extends Error{}; export const readError=async()=> 'Request failed'; export const useApi=()=>({api:window.fixture.api,token:async()=>null});"
        : "export const mp4Duration=async()=>108;" }));
  } }],
});
const css = await (await fetch("http://127.0.0.1:25769/website/src/index.css", { headers: { Accept: "text/css" } })).text();
await writeFile(path.join(directory, "fixture.html"), `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Minutes fixture preview</title><style>${css}</style></head><body style="margin:0"><div id="root"></div><script>${bundle.outputFiles[0].text.replaceAll("</script", "<\\/script")}</script></body></html>`);

const child = spawn("/repl/tools/bin/chromium", ["--headless", "--no-sandbox", "--disable-gpu",
  "--allow-file-access-from-files", "--remote-debugging-port=0",
  `--user-data-dir=/tmp/minutes-ui-browser-${process.pid}`, "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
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
  const ev = async expression => {
    const r = await call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description ?? JSON.stringify(r.exceptionDetails));
    return r.result.value;
  };
  const until = async (expression, label = expression) => {
    for (let i = 0; i < 100; i++) { if (await ev(expression)) return; await new Promise(r => setTimeout(r, 100)); }
    throw Error("Timed out: " + label + "\n" + await ev("document.body.innerText"));
  };
  const size = (width, height, mobile) => call("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile });
  const shot = async (name, full = true) => {
    const s = await call("Page.captureScreenshot", { format: "png", captureBeyondViewport: full });
    await writeFile(path.join(directory, name + ".png"), Buffer.from(s.data, "base64"));
  };
  const text = "document.body.innerText";
  await call("Page.enable");
  await size(390, 844, true);
  await call("Page.navigate", { url: new URL("file://" + path.join(directory, "fixture.html")).href });
  await until(`document.body.innerText.includes('Example: 60 minutes pack')`, "history rows");
  await until(`document.querySelectorAll('[data-testid^="pack-"]').length===4`, "four packs");
  assert.equal(await ev(`document.querySelector('[data-testid="header-balance"]').textContent`), "47 minutes");
  const order = await ev(`(()=>{const b=document.querySelector('.avt-balance').getBoundingClientRect(),u=document.querySelector('[data-testid="fixture-user-button"]').getBoundingClientRect();return b.right<=u.left;})()`);
  assert.ok(order, "Header balance must sit left of the account icon");
  assert.match(await ev(text), /\+60 min/); assert.match(await ev(text), /\u22122 min/); assert.match(await ev(text), /AVT-7B01E4/); assert.match(await ev(text), /Refunded/);
  assert.match(await ev(text), /\$9\.99/);
  assert.doesNotMatch(await ev(text), /credit/i);
  await shot("minutes-phone");
  await size(1280, 900, false); await new Promise(r => setTimeout(r, 300));
  await shot("minutes-desktop");
  for (const mode of ["empty", "error", "malformed"]) {
    await size(390, 844, true);
    await ev(`window.fixture.history='${mode}';window.fixture.render()`);
    await until(mode === "empty" ? `!!document.querySelector('[data-testid="history-empty"]')` : `document.body.innerText.includes('We could not load your history')`, mode);
    if (mode === "empty") assert.match(await ev(text), /Purchase records are not available right now/);
    await shot("minutes-history-" + mode);
  }
  // Cost step, enough minutes.
  await ev(`window.fixture.view='upload';window.fixture.history='rows';window.fixture.available=47;window.fixture.render()`);
  await until(`[...document.querySelectorAll('button')].some(b=>b.textContent==='Check cost'&&!b.disabled)`, "check cost enabled");
  await ev(`[...document.querySelectorAll('button')].find(b=>b.textContent==='Check cost').click()`);
  await until(`!!document.querySelector('[data-testid="instant-quote"]')`, "quote");
  assert.equal(await ev(`document.querySelector('[data-testid="instant-quote"]').textContent`), "This 1:48 video costs 2 minutes · You have 47");
  assert.equal(await ev(`getComputedStyle(document.querySelector('[data-testid="instant-quote"]')).color`), "rgb(36, 23, 58)");
  await shot("upload-cost-enough-phone");
  // Cost step, shortage: Buy minutes replaces Translate.
  await ev(`window.fixture.available=0;window.fixture.render()`);
  await until(`[...document.querySelectorAll('button')].some(b=>b.textContent==='Check cost'&&!b.disabled)`, "check cost enabled (shortage)");
  await ev(`[...document.querySelectorAll('button')].find(b=>b.textContent==='Check cost').click()`);
  await until(`!!document.querySelector('[data-testid="buy-minutes"]')`, "buy minutes");
  assert.equal(await ev(`document.querySelector('[data-testid="instant-quote"]').textContent`), "This 1:48 video costs 2 minutes · You have 0");
  assert.equal(await ev(`!!document.querySelector('[data-testid="insufficient"]')`), false, "No duplicate shortage warning");
  assert.equal(await ev(`getComputedStyle(document.querySelector('[data-testid="instant-quote"]')).color`), "rgb(164, 22, 26)", "Single top cost line turns red");
  assert.equal(await ev(`document.querySelector('[data-testid="instant-quote"]').getAttribute('role')`), "alert");
  assert.equal(await ev(`[...document.querySelectorAll('button')].some(b=>b.textContent==='Translate')`), false);
  assert.equal(await ev(`document.querySelector('[data-testid="buy-minutes"]').getAttribute('href')`), "/minutes");
  await shot("upload-shortage-phone");
  await size(1280, 900, false); await new Promise(r => setTimeout(r, 300));
  await shot("upload-shortage-desktop");
  assert.equal(await ev("window.fixture.posts"), 0);
  console.log("Minutes UI fixture screenshots saved to generated-artifacts/minutes-ui. Example data only; no real account, purchase or translation.");
} finally {
  ws?.close();
  child.kill("SIGTERM");
}
