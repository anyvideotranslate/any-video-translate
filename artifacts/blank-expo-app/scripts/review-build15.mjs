import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {reviewBrowser,wait} from './review-browser.mjs';
import {buildTranslateFixture} from './translate-review-fixture.mjs';
import {buildAuthFixture} from './auth-review-fixture.mjs';
const b=await reviewBrowser('build15',9560),{cmd,ev,size}=b;
const root=new URL('../../../generated-artifacts/build15/',import.meta.url);
await fs.mkdir(root,{recursive:true});
const results=[];
const q=id=>`document.querySelector('[data-testid="${id}"]')`;
const buttons=`[...document.querySelectorAll('[data-testid="auth-dialog-content"] [role="button"]')]`;
const emailButton=`${buttons}.find(e=>e.textContent==='Continue')`;
const googleButton=`${buttons}.find(e=>e.textContent==='Continue with Google')`;
async function ready(expression){for(let i=0;i<600;i++){if(await ev(expression))return;await wait(250);}throw Error(`Timed out: ${expression}`);}
async function shot(name){await wait(600);const s=await cmd('Page.captureScreenshot',{format:'png'});await fs.writeFile(new URL(name+'.png',root),Buffer.from(s.data,'base64'));}
async function navigate(){
  await cmd('Page.navigate',{url:'http://127.0.0.1:25876/'});
  await ready(`typeof __r!=='undefined' && [...__r.getModules().values()].some(m=>m.publicModule?.exports?.TranslateHome) && document.fonts.status==='loaded'`);
}
async function input(label,text){
  await ev(`document.querySelector('[data-testid="auth-dialog-content"] [aria-label="${label}"]').focus()`);
  await cmd('Input.insertText',{text});
}
async function openEmail(){
  await ev(`window.__authReview.mode('email')`);
  await ready(`!!document.querySelector('[data-testid="auth-dialog-content"] [aria-label="Email address"]') && !document.querySelector('[data-testid="auth-dialog-content"]').textContent.includes('Please wait')`);
  await input('Email address','qa@example.invalid');await input('Password','controlled-fixture');
  await ready(`!!${emailButton} && ${emailButton}.getAttribute('aria-disabled')!=='true'`);
}
try{
  await size(320,568);await navigate();await ev(await buildTranslateFixture());
  await ready(`!!${q('upload-gradient')}`);
  for(const [w,h] of [[320,568],[430,932]]){
    await size(w,h);
    await ev(`window.__translateReview.pick(1);window.__translateReview.state({step:'home',insufficient:true,prepared:{quote:{can_translate:false}},missingMinutesLabel:'1:29',priceLine:'This video costs 2:56 · You have 1:27'})`);
    await ready(`!!${q('top-up')}`);
    const text=await ev(`${q('insufficient-minutes')}.textContent`);
    assert.equal(text,'Not enough minutes (1:29 more needed). Top up to continue.');
    const disabled=`document.querySelector('#translate-review [aria-label="Translate"]')`;
    assert.equal(await ev(`${disabled}.getAttribute('aria-disabled')`),'true');
    assert.equal(await ev(`${q('top-up')}.getAttribute('role')`),'link');
    await ev(`${disabled}.click();${q('top-up')}.click()`);
    assert.equal(await ev(`window.__translateReview.log.starts`),0);
    assert.ok(await ev(`window.__translateReview.log.topups>0`));
    await wait(250);await shot(`shortfall-${w}`);
    results.push({test:'insufficient inline link + fixed disabled Translate',width:w,passed:true});
    await ev(`window.__translateReview.state({step:'player'})`);
    await ready(`!!${q('copy-transcript')}`);await ev(`${q('copy-transcript')}.click()`);
    await ready(`${q('copy-transcript')}.textContent==='Copied'`);
    assert.equal(await ev(`window.__translateReview.log.copiedText`),'0:00  Hola a todos, bienvenidos.\n0:04  Hoy visitamos el mercado.\n0:09  Mirad estas naranjas.');
    const geometry=await ev(`(()=>{const p=${q('result-video-area')}.getBoundingClientRect(),d=document.querySelector('#translate-review [aria-label="Download translated file"]').getBoundingClientRect();return{bottom:p.bottom,download:d.top};})()`);
    assert.ok(geometry.download>=geometry.bottom);
    await shot(`transcript-${w}`);results.push({test:'copy whole timestamped transcript and player separation',width:w,passed:true});
  }
  await navigate();await ev(await buildAuthFixture());await ready(`!!window.__authReview`);
  for(const method of ['google','email'])for(let i=0;i<5;i++){
    await ev(`window.__authReview.signedOut()`);
    const count=await ev(`window.__authReview.log.successes.length`);
    await openEmail();
    if(method==='google'){
      assert.ok(await ev(`!!${googleButton}`));
      await ev(`${googleButton}.click()`);
    }else await ev(`${emailButton}.click()`);
    await ready(`window.__authReview.log.successes.length===${count+1} && window.__authReview.log.mode==='closed'`);
    await wait(350);
    results.push({test:`controlled native ${method} sign out → sign in`,cycle:i+1,passed:true});
  }
  for(const [method,hang] of [['email','password'],['email','activation'],['google','activation'],['google','reload'],['google','browser']]){
    await ev(`window.__authReview.signedOut();window.__authReview.config.hang='${hang}';window.__authReview.config.diagnosticsHang=true`);
    await openEmail();
    const before=await ev(`window.__authReview.log.successes.length`);
    const start=Date.now();
    await ev(`${method==='email'?emailButton:googleButton}.click()`);
    await ready(`document.querySelector('[data-testid="auth-dialog-content"]').textContent.includes("Sign-in didn't finish. Please try again.")`);
    assert.match(await ev(`document.querySelector('[data-testid="auth-dialog-content"]').textContent`),/Reference: AVT-[A-F0-9]{12}/);
    await ready(`!document.querySelector('[data-testid="auth-dialog-content"]').textContent.includes('Please wait')`);
    assert.equal(await ev(`window.__authReview.log.successes.length`),before);
    await shot(`${method}-${hang}-timeout`);
    results.push({test:`controlled ${method} ${hang} timeout`,clock:'accelerated 20s',elapsedMs:Date.now()-start,passed:true});
    await ev(`window.__authReview.config.hang='';window.__authReview.config.diagnosticsHang=false`);
    await ready(`!!${method==='email'?emailButton:googleButton}`);
    await ev(`${method==='email'?emailButton:googleButton}.click()`);
    await ready(`window.__authReview.log.successes.length===${before+1} && window.__authReview.log.mode==='closed'`);
    results.push({test:`retry ${method} ${hang} without closing the form`,passed:true});
    await wait(350);
  }
  await ev(`window.__authReview.config.stepMs=20000;window.__authReview.config.hang='password'`);
  await openEmail();const started=Date.now();await ev(`${emailButton}.click()`);
  await ready(`document.querySelector('[data-testid="auth-dialog-content"]').textContent.includes("Sign-in didn't finish. Please try again.")`);
  const elapsed=Date.now()-started;assert.ok(elapsed>=19500&&elapsed<23000,String(elapsed));
  results.push({test:'real 20-second UI watchdog with a silent controlled email request',elapsedMs:elapsed,passed:true});
  await shot('real-20-second-timeout');
  await ev(`window.__authReview.config.hang='';window.__authReview.config.stepMs=350;window.__authReview.mode('closed')`);await wait(350);
  await openEmail();
  await ev(`${buttons}.find(e=>e.textContent==='Forgot password?').click()`);
  await ready(`document.querySelector('[data-testid="auth-dialog-content"]').textContent.includes('Send reset code')`);
  await ev(`${buttons}.find(e=>e.textContent==='Back to sign in').click()`);
  await ready(`!!${googleButton}`);
  results.push({test:'password recovery opens and returns through bounded resource reset',passed:true});
  await ev(`window.__authReview.mode('closed')`);await wait(350);
  await ev(`window.__authReview.mode('welcome')`);await ready(`window.__authReview.log.mode==='welcome' && [...document.querySelectorAll('[role="button"]')].some(e=>e.textContent==='Continue with Google')`);
  assert.equal(await ev(`document.body.textContent.includes('Your free minutes and videos are saved in your account.')`),false);
  await shot('welcome-back');
  await ev(`[...document.querySelectorAll('[role="button"]')].find(e=>e.textContent==='Continue without signing in').click()`);
  await ready(`!!${q('no-minutes-popup')}`);
  assert.equal(await ev(`${q('no-minutes-popup')}.querySelectorAll('[role="button"]').length`),1);
  assert.match(await ev(`${q('no-minutes-popup')}.textContent`),/No free minutes left\. Sign up and buy minutes to continue\./);
  await shot('guest-zero-popup');await ev(`${q('no-minutes-popup')}.querySelector('[role="button"]').click()`);
  await ready(`!!${q('guest-zero')}`);
  results.push({test:'welcome copy removed; one-button popup leads to controlled guest Translate 0:00',passed:true});
  await fs.writeFile(new URL('browser-checks.json',root),JSON.stringify({evidence:'Real components; SDK, browser return, account and clipboard controlled. Not physical Android or real-provider authentication.',results},null,2));
  console.log(JSON.stringify(results,null,2));
}finally{b.close();}
