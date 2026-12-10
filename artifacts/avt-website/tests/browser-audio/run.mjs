import{build}from'vite';import react from'@vitejs/plugin-react';import tailwind from'@tailwindcss/vite';
import path from'node:path';import http from'node:http';import{spawn,execFileSync}from'node:child_process';
import{readFile,writeFile,mkdir}from'node:fs/promises';import assert from'node:assert/strict';
const here=path.dirname(new URL(import.meta.url).pathname),out='/tmp/avt-audio-browser';
await build({root:here,configFile:false,logLevel:'error',plugins:[react(),tailwind()],base:'./',
  resolve:{alias:{'@clerk/react':path.join(here,'../browser/clerk-stub.ts'),'@':path.resolve(here,'../../src')}},
  build:{outDir:out,emptyOutDir:true,minify:false}});
for(const [name,codec]of[['tone.wav','pcm_s16le'],['tone.m4a','aac']])execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','sine=duration=2','-c:a',codec,path.join(out,name)]);
const server=http.createServer(async(q,s)=>{try{const p=path.join(out,q.url==='/'?'index.html':q.url.split('?')[0]);s.setHeader('Content-Type',p.endsWith('.js')?'text/javascript':p.endsWith('.css')?'text/css':p.endsWith('.wav')?'audio/wav':p.endsWith('.m4a')?'audio/mp4':'text/html');s.end(await readFile(p));}catch{s.statusCode=404;s.end();}});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const pause=ms=>new Promise(r=>setTimeout(r,ms)),port=19372;
const chrome=spawn('chromium',['--headless=new','--no-sandbox','--disable-gpu',`--remote-debugging-port=${port}`,`--user-data-dir=/tmp/avt-audio-chrome-${process.pid}`,'about:blank'],{stdio:'ignore'});
let ws;
try{
  let target;for(let i=0;i<60;i++){try{target=(await(await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t=>t.type==='page'&&t.url==='about:blank');if(target)break;}catch{}await pause(100);}
  ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise(r=>ws.onopen=r);
  let seq=0;const pending=new Map(),errors=[];ws.onmessage=e=>{const d=JSON.parse(e.data);if(d.method==='Runtime.exceptionThrown')errors.push(d.params.exceptionDetails.exception?.description??d.params.exceptionDetails.text);if(d.id){pending.get(d.id)?.(d);pending.delete(d.id);}};
  const send=(method,params={})=>new Promise(r=>{const id=++seq;pending.set(id,r);ws.send(JSON.stringify({id,method,params}));});
  const evaluate=async expression=>{const d=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(d.result?.exceptionDetails)throw Error(d.result.exceptionDetails.text);return d.result?.result?.value;};
  await send('Page.enable');await send('Runtime.enable');
  const navigation=await send('Page.navigate',{url:`http://127.0.0.1:${server.address().port}`});
  for(let i=0;i<100;i++){if(await evaluate('!!document.querySelector("audio")'))break;await pause(100);}
  if(await evaluate('document.querySelectorAll("audio").length')===0)console.error({navigation,dom:await evaluate('document.documentElement.outerHTML'),errors});
  assert.equal(await evaluate('document.querySelectorAll("video").length'),0);
  assert.equal(await evaluate('document.querySelectorAll("audio").length'),1);
  const dir=path.resolve(here,'../../../../generated-artifacts/audio-review');await mkdir(dir,{recursive:true});
  for(const [name,width,height]of[['desktop',1280,820],['phone',402,874]]){
    await send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:width<500});await pause(200);
    const image=await send('Page.captureScreenshot',{format:'png'});await writeFile(path.join(dir,`web-audio-${name}.png`),Buffer.from(image.result.data,'base64'));
  }
  await evaluate('document.querySelector("audio").dispatchEvent(new Event("error"))');await pause(400);
  assert.equal(await evaluate('__audio.calls.includes("preview")'),true);
  assert.equal(await evaluate('document.body.textContent.includes("Downloads and sharing keep your original audio format")'),true);
  await evaluate('__audio.original()');await pause(250);
  await evaluate('document.querySelector("audio").dispatchEvent(new Event("error"))');await pause(250);
  assert.equal(await evaluate('__audio.calls.includes("original-preview")'),true);
  await evaluate('__audio.video()');await pause(150);
  assert.equal(await evaluate('document.querySelectorAll("video").length'),1);
  console.log('PASS: real audio controls, M4A fallback, separate original preview, video regression; desktop/phone screenshots saved.');
}finally{ws?.close();chrome.kill('SIGKILL');server.closeAllConnections();server.close();}
