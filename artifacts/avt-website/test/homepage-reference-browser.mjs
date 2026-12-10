// Verify the real home route without authentication mocks or paid API requests.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const out = `${root}generated-artifacts/homepage-reference`;
const base = process.env.HOMEPAGE_REVIEW_URL || "http://127.0.0.1:25769";
await mkdir(out, { recursive: true });
const chrome = spawn("/repl/tools/bin/chromium", [
  "--headless", "--no-sandbox", "--disable-gpu", "--remote-debugging-port=0",
  `--user-data-dir=/tmp/homepage-reference-${process.pid}`, "about:blank",
], { stdio: ["ignore", "ignore", "pipe"] });
let ws;
try {
  const endpoint = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error("Chromium startup timeout")), 15000);
    chrome.stderr.on("data", d => {
      const m = String(d).match(/DevTools listening on (ws:\/\/\S+)/);
      if (m) { clearTimeout(timer); resolve(m[1]); }
    });
    chrome.on("error", reject);
  });
  const tabs = await (await fetch(new URL(endpoint).origin.replace("ws:", "http:") + "/json/list")).json();
  ws = new WebSocket(tabs.find(t => t.type === "page").webSocketDebuggerUrl);
  await new Promise(resolve => ws.addEventListener("open", resolve, { once: true }));
  let serial = 0;
  const pending = new Map(), exceptions = [], audioRequests = [];
  ws.addEventListener("message", e => {
    const r = JSON.parse(e.data);
    if (r.method === "Runtime.exceptionThrown") exceptions.push(r.params.exceptionDetails.text);
    if (r.method === "Network.requestWillBeSent" && r.params.request.url.includes("/audio/home-demo/")) audioRequests.push(r.params.request.url);
    if (r.id && pending.has(r.id)) {
      const p = pending.get(r.id); pending.delete(r.id);
      r.error ? p.reject(Error(r.error.message)) : p.resolve(r.result);
    }
  });
  const call = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++serial; pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const ev = async expression => {
    const r = await call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };
  const until = async (expression, label = expression) => {
    for (let i = 0; i < 150; i++) {
      if (await ev(expression)) return;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw Error(`Timed out: ${label}`);
  };
  const size = (width, height) => call("Emulation.setDeviceMetricsOverride", {
    width, height, deviceScaleFactor: 1, mobile: width < 768,
  });
  const shot = async (name, full = true) => {
    const { contentSize } = await call("Page.getLayoutMetrics");
    const image = await call("Page.captureScreenshot", {
      format: "png", captureBeyondViewport: full,
      ...(full ? { clip: { x: 0, y: 0, width: contentSize.width, height: contentSize.height, scale: 1 } } : {}),
    });
    await writeFile(`${out}/${name}.png`, Buffer.from(image.data, "base64"));
  };
  await call("Page.enable");
  await call("Runtime.enable");
  await call("Network.enable");
  await size(1280, 900);
  await call("Page.navigate", { url: base + "/" });
  await until(`document.querySelectorAll('[data-testid="homepage-language-chip"]').length===5`);
  await until(`getComputedStyle(document.querySelector('.hv2-frame')).position==='relative'`, "Home stylesheet loaded");
  await ev("document.fonts.ready.then(()=>true)");
  await until(`(()=>{const i=document.querySelector('[data-testid="homepage-play-soon"] img');return i.complete&&i.naturalWidth>0})()`, "Official badge loaded");
  await ev(`[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Got it')?.click()`);
  assert.equal(await ev("document.querySelectorAll('h1').length"), 1);
  assert.equal(await ev("document.querySelector('h1').textContent.replace(/\\s+/g,' ').trim()"), "Any video. Your language. A real voice.");
  assert.match(await ev("document.title"), /Any video\. Your language\. A real voice\./);
  assert.ok(await ev(`document.querySelector('meta[name="description"]').content.length>40`));
  assert.equal(await ev(`document.querySelectorAll('[data-testid="homepage-subtitle"]').length`), 1);
  assert.equal(await ev(`document.querySelectorAll('[data-testid="homepage-statement"]').length`), 5);
  assert.doesNotMatch(await ev("document.body.innerText"), /Demo clip ·|logo placeholder/);
  assert.equal(audioRequests.length, 0, "No audio loads on arrival");
  const sentences = [
    "It doesn’t matter how slow you go as long as you don’t stop.",
    "इससे फर्क नहीं पड़ता कि आप कितनी धीमी गति से चलते हैं, जब तक आप रुकते नहीं।",
    "Tidak masalah seberapa lambat kamu berjalan, selama kamu tidak berhenti.",
    "Kò ṣe pàtàkì bí ó ṣe ń lọ lọ́ra, pàtàkì ni pé kí ó má dá dúró.",
    "لا يهم مدى بطئك، طالما أنك لا تتوقف.",
  ];
  // Silent auto-cycle: advances without audio and without moving focus.
  await until(`document.querySelector('[data-testid="homepage-subtitle"] p').textContent!==${JSON.stringify(sentences[0])}`, "Demo auto-cycles");
  assert.equal(await ev(`document.querySelectorAll('[role="tab"][aria-selected="true"]').length`), 1);
  assert.equal(await ev(`document.activeElement===document.body||!document.activeElement?.closest('.hv2-demo')`), true, "Auto-cycle never steals focus");
  assert.equal(audioRequests.length, 0, "Auto-cycle never loads audio");
  await until(`!!document.querySelector('.hv2-sub-out[aria-hidden="true"]')`, "Outgoing sample crossfades out");
  assert.equal(await ev(`document.querySelectorAll('[data-testid="homepage-subtitle"]').length`), 1, "Outgoing layer has no test id");
  await until(`!document.querySelector('.hv2-sub-out')`, "Outgoing layer removed after crossfade");
  const select = async slot => {
    await ev(`document.querySelectorAll('[data-testid="homepage-language-chip"]')[${slot}].click()`);
    await until(`document.querySelector('[data-testid="homepage-subtitle"] p').textContent===${JSON.stringify(sentences[slot])}`);
    assert.equal(await ev(`document.querySelectorAll('[role="tab"][aria-selected="true"]').length`), 1);
  };
  for (let slot = 0; slot < 5; slot++) await select(slot);
  assert.equal(await ev(`document.querySelector('.hv2-demo').dataset.auto`), "off", "Manual selection pauses cycling");
  await new Promise(resolve => setTimeout(resolve, 2200));
  assert.equal(await ev(`document.querySelector('[data-testid="homepage-subtitle"] p').textContent`), sentences[4], "Stays on manual pick");
  assert.equal(await ev(`document.querySelector('[data-testid="homepage-subtitle"]').dir`), "rtl");
  assert.equal(audioRequests.length, 0, "Selecting silent tabs does not load audio");
  await select(0);
  // Real media requests verify assets; playback-state/race tests below use a
  // deterministic media double because some controlled browsers lack AAC.
  await ev(`document.querySelector('[data-testid="homepage-demo-play"]').click()`);
  await until(`performance.getEntriesByType('resource').some(e=>e.name.includes('/audio/home-demo/en.m4a'))`, "Tapped clip requested");
  assert.ok(audioRequests.some(url => url.endsWith("/en.m4a")));
  await until(`document.querySelector('[data-testid="homepage-demo-play"]')?.textContent.includes('Pause')`, "Real AAC playback starts");
  for (let slot = 1; slot < 5; slot++) {
    await select(slot);
    await until(`document.querySelector('[data-testid="homepage-demo-play"]')?.textContent.includes('Pause')`, `Real AAC language ${slot} plays`);
    assert.ok(audioRequests.some(url => url.endsWith(`/${["en", "hi", "id", "yo", "ar"][slot]}.m4a`)));
  }
  await ev(`document.querySelector('[data-testid="homepage-demo-play"]').click()`);
  await call("Page.navigate", { url: base + "/" });
  await until(`(()=>{const b=document.querySelector('[data-testid="homepage-demo-play"]');return b&&Object.keys(b).some(k=>k.startsWith('__reactProps'))})()`, "Player hydrated");
  await ev(`window.demoAudios=[];window.Audio=class{
    constructor(){this.paused=true;this.error=null;window.demoAudios.push(this)}
    play(){this.paused=false;this.onplaying?.();return Promise.resolve()}
    pause(){this.paused=true}removeAttribute(){this.src=''}load(){}
  }`);
  await ev(`document.querySelector('[data-testid="homepage-demo-play"]').click()`);
  await until(`document.querySelector('[data-testid="homepage-demo-play"]').textContent.includes('Pause')`);
  for (let slot = 1; slot < 5; slot++) {
    await select(slot);
    assert.ok(await ev(`demoAudios.slice(0,-1).every(a=>a.paused)`), "Previous clips stopped");
    assert.match(await ev(`demoAudios.at(-1).src`), new RegExp(`/${["en","hi","id","yo","ar"][slot]}\\.m4a$`));
  }
  await ev(`demoAudios.at(-1).onended()`);
  await until(`document.querySelector('[data-testid="homepage-demo-play"]').textContent.includes('Tap to hear it')`);
  await select(0);
  await ev(`document.querySelector('[data-testid="homepage-demo-play"]').click();demoAudios.at(-1).onerror()`);
  await until(`!document.querySelector('[data-testid="homepage-demo-play"]')`);
  await select(1);
  assert.ok(await ev(`!!document.querySelector('[data-testid="homepage-demo-play"]')`), "Missing clip hides only its own button");
  await select(2);
  const badge = await ev(`(()=>{const c=document.querySelector('[data-testid="homepage-play-soon"]'),i=c.querySelector('img');return {text:c.textContent,interactive:!!c.closest('a,button')||!!c.querySelector('a,button'),loaded:i.complete&&i.naturalWidth>0,src:i.src}})()`);
  assert.match(badge.text, /Coming soon to Google Play/);
  assert.equal(badge.interactive, false);
  assert.equal(badge.loaded, true);
  assert.match(badge.src, /google-play-badge-en\.png/);
  assert.match(await ev(`getComputedStyle(document.querySelector('main')).fontFamily`), /Anek/);
  assert.match(await ev("document.querySelector('footer').textContent"), /speaker.*voice is matched automatically/);
  for (const path of ["/privacy", "/terms", "/languages", "/pricing", "/how-it-works", "/faq"]) {
    assert.ok(await ev(`[...document.querySelectorAll('footer a')].some(a=>new URL(a.href).pathname.endsWith('${path}'))`), `Footer route ${path}`);
  }
  // Voice statements still animate; the selected player language never does.
  for (let slot = 0; slot < 5; slot++) {
    await ev(`document.getAnimations().forEach(a=>{a.pause();a.currentTime=${slot * 3000 + 1000}})`);
    await new Promise(resolve => setTimeout(resolve, 40));
    const visible = await ev(`(()=>{const active=s=>[...document.querySelectorAll(s)].map((e,i)=>({i,o:Number(getComputedStyle(e).opacity)})).filter(x=>x.o>.7).map(x=>x.i);return {subtitles:active('[data-testid="homepage-subtitle"]'),statements:active('[data-testid="homepage-statement"]'),chips:[...document.querySelectorAll('[data-testid="homepage-language-chip"]')].map((e,i)=>({i,c:getComputedStyle(e).backgroundColor})).filter(x=>x.c==='rgb(244, 166, 42)').map(x=>x.i)}})()`);
    assert.deepEqual(visible.subtitles, [0], "Selected subtitle stays visible");
    assert.deepEqual(visible.statements, [slot], `Statement cycle slot ${slot}`);
    assert.deepEqual(visible.chips, [2], "Player does not auto-switch language");
  }
  await ev("document.getAnimations().forEach(a=>{a.pause();a.currentTime=1000})");
  await shot("desktop-full");
  await shot("desktop-hero", false);
  assert.equal(await ev(`getComputedStyle(document.querySelector('.hv2-good-mobile')).display`), "none", "Desktop benefits remain in their original position");
  for (const width of [360, 390]) {
    await size(width, 844);
    await new Promise(resolve => setTimeout(resolve, 150));
    assert.ok(await ev("document.documentElement.scrollWidth<=window.innerWidth"), `${width}px document must not scroll sideways`);
    assert.equal(await ev(`getComputedStyle(document.querySelector('.hv2-good-desktop')).display`), "none");
    assert.equal(await ev(`Math.round(document.querySelector('.hv2-good-mobile').getBoundingClientRect().top-document.querySelector('.hv2-demo').getBoundingClientRect().bottom)`), 48, "Phone benefits follow the player with a two-line gap");
    assert.ok(await ev(`[...document.querySelectorAll('[data-testid="homepage-language-chip"]')].every(e=>{const r=e.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth})`), `${width}px tabs within viewport`);
    assert.equal(await ev(`new Set([...document.querySelectorAll('[data-testid="homepage-language-chip"]')].map(e=>e.offsetTop)).size`), 1, "Phone tabs stay in one row");
    for (let slot = 0; slot < 5; slot++) {
      await select(slot);
      assert.ok(await ev(`(()=>{const p=document.querySelector('[data-testid="homepage-subtitle"] p').getBoundingClientRect(),c=document.querySelector('.hv2-screen').getBoundingClientRect();return p.left>=c.left&&p.right<=c.right&&p.top>=c.top&&p.bottom<=c.bottom})()`), `${width}px subtitle ${slot} is not clipped`);
      if (width === 390 && slot === 1) {
        await ev(`document.querySelector('[data-testid="homepage-demo-card"]').scrollIntoView({block:'center'})`);
        await shot("phone-hindi-card", false);
      }
    }
    await ev("document.getAnimations().forEach(a=>{a.pause();a.currentTime=1000})");
    await shot(`phone-${width}`);
    await ev(`document.querySelector('[data-testid="homepage-demo-card"]').scrollIntoView({block:'center'})`);
    await shot(`phone-${width}-card`, false);
  }
  await call("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  assert.equal(await ev("document.getAnimations().length"), 0);
  assert.equal(await ev(`Number(getComputedStyle(document.querySelector('[data-testid="homepage-subtitle"]')).opacity)`), 1);
  assert.equal(await ev(`Number(getComputedStyle(document.querySelector('[data-testid="homepage-statement"]')).opacity)`), 1);
  await call("Page.navigate", { url: base + "/" });
  await until(`document.querySelector('.hv2-demo')?.dataset.auto==='off'`, "Reduced motion stops cycling at load");
  await new Promise(resolve => setTimeout(resolve, 2200));
  assert.equal(await ev(`document.querySelector('[data-testid="homepage-subtitle"] p').textContent`), sentences[0], "No cycling with reduced motion");
  assert.equal(await ev(`document.querySelectorAll('.hv2-sub-out').length`), 0, "No crossfade layer with reduced motion");
  await ev(`document.querySelectorAll('[data-testid="homepage-language-chip"]')[3].click()`);
  await until(`document.querySelector('[data-testid="homepage-subtitle"] p').textContent===${JSON.stringify(sentences[3])}`, "Manual selection works with reduced motion");
  await call("Emulation.setEmulatedMedia", { features: [] });
  await call("Page.navigate", { url: base + "/" });
  await until(`document.querySelector('.hv2-demo')?.dataset.auto==='on'`, "Cycling resumes without reduced motion");
  await call("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  await until(`document.querySelector('.hv2-demo').dataset.auto==='off'`, "Runtime reduced-motion change stops cycling");
  await call("Emulation.setEmulatedMedia", { features: [] });
  await size(1280, 900);
  assert.ok(await ev(`[...document.querySelectorAll('a')].some(a=>a.textContent.trim()==='Translate a video free'&&new URL(a.href).pathname.endsWith('/translate'))`), "CTA targets the existing Translate route");
  await ev(`[...document.querySelectorAll('a')].find(a=>a.textContent.trim()==='Translate a video free').click()`);
  await until(`document.body.innerText.includes('Sign in to translate')`, "Translate follows existing sign-in guard");
  assert.match(await ev("location.pathname"), /\/(?:translate|sign-in)$/);
  await call("Page.navigate", { url: base + "/" });
  await until(`document.querySelectorAll('[data-testid="homepage-language-chip"]').length===5`);
  await ev(`[...document.querySelectorAll('a')].find(a=>a.textContent.trim()==='Sign in').click()`);
  await until(`location.pathname.includes('/sign-in')`);
  await until(`!!document.querySelector('input')`, "Existing Clerk sign-in renders");
  assert.deepEqual(exceptions, [], "No browser JavaScript exceptions");
  console.log("Homepage checks passed: lazy audio, silent auto-cycle and pauses, language switching, stop/end/missing clips, exact text, RTL, 360/390/1280px layout, reduced motion and existing navigation.");
  console.log(`Screenshots: ${out}`);
} finally {
  ws?.close();
  chrome.kill("SIGTERM");
}
