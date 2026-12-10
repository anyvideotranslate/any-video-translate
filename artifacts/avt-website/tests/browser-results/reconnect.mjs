// Real dev client + real file input, controlled auth/upload. No paid requests.
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import tailwind from "@tailwindcss/vite";
import { stablePreview } from "../../scripts/stable-preview.ts";
import path from "node:path";
import { spawn } from "node:child_process";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
const here = path.dirname(new URL(import.meta.url).pathname);
const root = path.resolve(here, "../../../..");
const sleep = ms => new Promise(r => setTimeout(r, ms));
const chrome = spawn("chromium", ["--headless=new", "--no-sandbox", "--disable-gpu", "--remote-debugging-port=9721", `--user-data-dir=/tmp/avt-reconnect-${process.pid}`, "about:blank"], { stdio: "ignore" });
let ws, server;
try {
  let target;
  for (let i=0;i<80&&!target;i++) { try { target=(await(await fetch("http://127.0.0.1:9721/json")).json()).find(t=>t.type==="page"); } catch {} if(!target)await sleep(100); }
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise(r=>ws.addEventListener("open",r,{once:true}));
  let next=0; const pending=new Map();
  const send=(method,params={})=>new Promise((resolve,reject)=>{
    const id=++next,t=setTimeout(()=>reject(Error(`timeout: ${method}`)),15000);
    pending.set(id,m=>{clearTimeout(t);m.error?reject(Error(JSON.stringify(m.error))):resolve(m.result);});
    ws.send(JSON.stringify({id,method,params}));
  });
  ws.addEventListener("message",e=>{
    const m=JSON.parse(e.data);
    if(m.id){pending.get(m.id)?.(m);pending.delete(m.id);}
  });
  const ev=async expression=>{const r=await send("Runtime.evaluate",{expression,returnByValue:true,awaitPromise:true,userGesture:true});if(r.exceptionDetails)throw Error(JSON.stringify(r.exceptionDetails));return r.result?.value;};
  const until=async expression=>{for(let i=0;i<100;i++){if(await ev(`Boolean(${expression})`))return;await sleep(100);}throw Error(expression);};
  await send("Page.enable"); await send("Runtime.enable");
  // In this isolated fixture only, let attempted navigation finish so we can
  // count actual reloads without racing Chrome's beforeunload-dialog teardown.
  // The real application's leave guard is unchanged and tested separately.
  await send("Page.addScriptToEvaluateOnNewDocument", { source: `
    sessionStorage.setItem('reconnect-loads', String(Number(sessionStorage.getItem('reconnect-loads') || 0) + 1));
    const listen = window.addEventListener.bind(window);
    window.addEventListener = (type, ...args) => { if (type !== 'beforeunload') listen(type, ...args); };
  ` });
  await send("Emulation.setDeviceMetricsOverride",{width:390,height:844,deviceScaleFactor:1,mobile:true});
  const evidence=[];
  for(const guarded of [false,true]){
    server=await createServer({root:here,configFile:false,logLevel:"error",
      plugins:[react(),tailwind(),...(guarded?[stablePreview()]:[])],
      resolve:{alias:{"@clerk/react":path.resolve(here,"../browser-quote/clerk-stub.tsx"),"@":path.resolve(here,"../../src")}},
      server:{host:"127.0.0.1",port:0}});
    await server.listen();
    await send("Page.navigate",{url:`http://127.0.0.1:${server.httpServer.address().port}/`});
    await until("!!window.__results");
    await ev("__results.holdUpload();__results.show('upload')");
    await until("!!document.querySelector('input[type=file]')");
    const doc=await send("DOM.getDocument");
    const input=await send("DOM.querySelector",{nodeId:doc.root.nodeId,selector:"input[type=file]"});
    await send("DOM.setFileInputFiles",{nodeId:input.nodeId,files:[path.join(root,"generated-artifacts/result-redesign/portrait/output.mp4")]});
    await until("__results.log.stages===1");
    await send("Input.dispatchMouseEvent",{type:"mousePressed",x:20,y:20,button:"left",clickCount:1});
    await send("Input.dispatchMouseEvent",{type:"mouseReleased",x:20,y:20,button:"left",clickCount:1});
    const before=await ev("Number(sessionStorage.getItem('reconnect-loads'))");
    // Gallery/background suspension can lose this socket without any code edit.
    for(const client of server.ws.clients)client.socket.terminate();
    await sleep(2500);
    const after=await ev("Number(sessionStorage.getItem('reconnect-loads'))");
    const reloaded=after>before;
    assert.equal(reloaded,!guarded,guarded?"protected preview still navigated":"original Vite reload not reproduced");
    assert.equal(await ev("__results.log.jobs"),0,"selection/reconnect must not submit a translation");
    if(guarded)assert.equal(await ev("__results.log.stages"),1,"upload must remain staged only once");
    evidence.push({guarded,reloaded,translationStarts:0,device:"controlled mobile Chromium, not a physical Android gallery"});
    await send("Page.navigate",{url:"about:blank"}); await server.close();server=null;
  }
  await writeFile(path.join(root,"generated-artifacts/result-redesign/reconnect.json"),JSON.stringify(evidence,null,2));
  console.log("PASS: original Vite reconnect reloads during file upload; guarded preview preserves the page and never submits a job.");
} finally {ws?.close();chrome.kill("SIGKILL");await server?.close();}
