// Controlled SDK/clock tests. NOT real Google/email or physical-device evidence.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createRequire} from 'node:module';
const ts=createRequire(import.meta.url)('typescript'), cache=new Map();
let clerk;
const modules={
  '@clerk/expo':{useClerk:()=>clerk},
  'expo-web-browser':{openAuthSessionAsync:async()=>({type:'success',url:'anyvideotranslate://sso-callback?rotating_token_nonce=fixture'})},
};
function load(name){
  if(cache.has(name))return cache.get(name);
  const source=fs.readFileSync(new URL(`../lib/${name}.ts`,import.meta.url),'utf8'),m={exports:{}};
  const code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  new Function('exports','module','require','setTimeout',code)(m.exports,m,p=>modules[p]??load(p.replace('./','')),
    (fn,ms)=>setTimeout(fn,ms===20000?30:ms));
  cache.set(name,m.exports);return m.exports;
}
const {AuthAttempt,AuthInterrupted,boundedAuthResource,AUTH_STEP_TIMEOUT_MS}=load('authAttempt');
const {cleanSignOut,waitForSignOut}=load('authSession');
assert.equal(AUTH_STEP_TIMEOUT_MS,20000);
const tests=[];
async function check(name,fn){await fn();tests.push(name);console.log('PASS',name);}
await check('each silent step stops at the configured 20-second deadline',async()=>{
  const a=new AuthAttempt();
  await assert.rejects(a.step('email.password',()=>new Promise(()=>{})),e=>e instanceof AuthInterrupted&&e.timedOut&&e.step==='email.password');
  await assert.rejects(a.step('late activation',async()=>true),AuthInterrupted);
});
await check('a late native return cannot bypass the deadline while JS timers are paused',async()=>{
  const originalNow=Date.now;
  try{
    let now=originalNow();Date.now=()=>now;
    const a=new AuthAttempt();
    await assert.rejects(a.step('google.browser_return',async()=>{now+=20001;return{type:'success'};}),e=>e instanceof AuthInterrupted&&e.timedOut);
    const b=new AuthAttempt();
    await assert.rejects(b.step('google.late_failure',async()=>{now+=20001;throw Error('controlled late SDK response');}),e=>e instanceof AuthInterrupted&&e.timedOut);
  }finally{Date.now=originalNow;}
});
await check('closed form rejects late results and cannot begin another step',async()=>{
  let complete;const a=new AuthAttempt(), p=a.step('password',()=>new Promise(r=>complete=r));
  await Promise.resolve();a.cancel();complete?.({status:'complete'});
  await assert.rejects(p,e=>e instanceof AuthInterrupted&&!e.timedOut);
  await assert.rejects(a.step('activate',async()=>assert.fail('must not activate')),AuthInterrupted);
});
await check('sign-in waits for the actual logout even after its UI timeout',async()=>{
  let finish;let reset=false;const p=cleanSignOut(()=>new Promise(r=>finish=r),async()=>{reset=true;});
  await assert.rejects(p,e=>e instanceof AuthInterrupted&&e.timedOut);
  let passed=false;const waiting=waitForSignOut().then(()=>{passed=true;});
  await Promise.resolve();assert.equal(passed,false);assert.equal(reset,false);
  finish();await waiting;assert.equal(reset,true);assert.equal(passed,true);
});
await check('failed logout is not falsely treated as successful cleanup',async()=>{
  await assert.rejects(cleanSignOut(async()=>{throw Error('controlled offline');},async()=>assert.fail('must not reset first')));
});
const cycleResults={email:[],google:[]};
for(const method of ['email','google'])for(let cycle=1;cycle<=5;cycle++){
  await check(`${method} controlled sign out → sign in ${cycle}/5`,async()=>{
    let active='previous', persisted=true, resets=0, activations=0, current;
    const si={status:'complete',createdSessionId:null,firstFactorVerification:{status:'verified',externalVerificationRedirectURL:new URL('https://example.invalid/oauth')},
      reset:async()=>{si.status='needs_identifier';si.createdSessionId=null;resets++;},
      password:async()=>{assert.equal(active,null);assert.equal(persisted,false);si.status='complete';si.createdSessionId='new';return{};},
      create:async()=>{si.status='needs_first_factor';si.createdSessionId=null;return si;},
      reload:async()=>{si.status='complete';si.createdSessionId='new';return si;},
      finalize:async()=>{active='new';persisted=true;activations++;return{};},
    };
    const su={status:'missing_requirements',reset:async()=>{resets++;}};
    clerk={client:{signIn:si,signUp:su},setActive:async({session})=>{active=session;persisted=true;activations++;}};
    await cleanSignOut(async()=>{active=null;persisted=false;},async()=>{await Promise.all([si.reset(),su.reset()]);});
    assert.equal(resets,2);assert.equal(active,null);
    current=new AuthAttempt();await current.step('logout barrier',waitForSignOut);
    if(method==='email'){
      const resource=boundedAuthResource(si,()=>current,'email');
      await resource.password({});assert.equal(resource.status,'complete');await resource.finalize();
    }else{
      const {useInstrumentedGoogleSSO}=load('useInstrumentedGoogleSSO');
      const result=await useInstrumentedGoogleSSO()('anyvideotranslate://sso-callback',()=>{},(n,fn)=>current.step(n,fn));
      assert.equal(result.createdSessionId,'new');assert.equal(result.signIn.status,'complete');
      await current.step('session_activation',()=>result.setActive({session:result.createdSessionId}));
    }
    assert.equal(active,'new');assert.equal(activations,1);assert.equal(persisted,true);current.cancel();
    cycleResults[method].push('passed');
  });
}
await check('nested verification/reset methods are bounded and preserve this/status/arrays',async()=>{
  const a=new AuthAttempt();const factors=[{strategy:'email_code'}];
  const resource=boundedAuthResource({status:'needs_second_factor',supportedSecondFactors:factors,mfa:{value:7,sendEmailCode(){assert.equal(this.value,7);return Promise.resolve({});}}},()=>a,'email');
  assert.equal(resource.supportedSecondFactors,factors);assert.equal(resource.status,'needs_second_factor');
  await resource.mfa.sendEmailCode();a.cancel();
});
await check('minute shortfall uses seconds and never invents an unknown balance',async()=>{
  const {formatMinuteShortfall:f}=load('minuteShortfall');
  assert.equal(f(176,87),'1:29');assert.equal(f(176,0),'2:56');assert.equal(f(100,110),'0:00');
  assert.equal(f(100,null),null);assert.equal(f(100,NaN),null);
});
await check('whole transcript copies every line with timestamps and original scripts',async()=>{
  const {formatTranscript}=load('transcript');
  assert.equal(formatTranscript([{start:0,text:'Hello'},{start:89,text:'தமிழ்'}]),'0:00  Hello\n1:29  தமிழ்');
});
const out=new URL('../../../generated-artifacts/build15/',import.meta.url);
fs.mkdirSync(out,{recursive:true});
fs.writeFileSync(new URL('controlled-tests.json',out),JSON.stringify({evidence:'controlled SDK and accelerated clock, not real-provider/device tests',tests,cycleResults},null,2));
