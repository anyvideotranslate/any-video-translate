// Real native auth components, controlled SDK/browser/diagnostics and accelerated
// timeout only. Never signs a person in or touches live account/purchase state.
import fs from 'node:fs/promises';
import {createRequire} from 'node:module';
export async function buildAuthFixture(){
  const ts=createRequire(import.meta.url)('typescript'), code={};
  for(const [key,path] of Object.entries({
    dialog:'components/AuthDialog',google:'components/GoogleSignInButton',welcome:'components/WelcomeBackSheet',
    popup:'components/NoMinutesPopup',attempt:'lib/authAttempt',session:'lib/authSession',
    sso:'lib/useInstrumentedGoogleSSO',messages:'lib/authMessages',
  })){
    code[key]=ts.transpileModule(await fs.readFile(new URL(`../${path}.tsx`,import.meta.url)).catch(()=>fs.readFile(new URL(`../${path}.ts`,import.meta.url))).then(b=>b.toString()),{
      compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX},
    }).outputText;
  }
  return `(${mount.toString()})(${JSON.stringify(code)})`;
}
function mount(code){
  const all=[...__r.getModules().values()].map(m=>m.publicModule?.exports).filter(Boolean);
  const R=all.find(e=>e.createElement&&e.useState),D=all.find(e=>e.createRoot),rn=all.find(e=>e.View&&e.Pressable&&e.StyleSheet);
  const RN={...rn,Platform:{...rn.Platform,OS:'android'}};
  const S=all.find(e=>e.C?.paper&&e.F?.display),SA=all.find(e=>e.SafeAreaProvider),SVG=all.find(e=>e.Path&&e.Circle&&e.default),JSX=all.find(e=>e.jsx&&e.jsxs);
  const h=R.createElement,config={hang:'',diagnosticsHang:false,stepMs:350},log={successes:[],resets:0,diagnostics:[],signedOut:0},cache={};
  let active=null,session=0,reference=0,setMode=()=>{};
  const never=()=>new Promise(()=>{});
  const raw={
    status:'needs_identifier',createdSessionId:null,supportedSecondFactors:[],
    firstFactorVerification:{status:'verified',externalVerificationRedirectURL:new URL('https://example.invalid/oauth')},
    async reset(){raw.status='needs_identifier';raw.createdSessionId=null;log.resets++;},
    async password(){if(config.hang==='password')return never();raw.status='complete';raw.createdSessionId=`controlled-${++session}`;return{};},
    async finalize(){if(config.hang==='activation')return never();active=raw.createdSessionId;return{};},
    async create(){raw.status='needs_first_factor';raw.createdSessionId=null;return raw;},
    async reload(){if(config.hang==='reload')return never();raw.status='complete';raw.createdSessionId=`controlled-${++session}`;return raw;},
  };
  const signup={status:'missing_requirements',reset:async()=>{log.resets++;}};
  const clerk={client:{signIn:raw,signUp:signup},setActive:async({session})=>{if(config.hang==='activation')return never();active=session;}};
  const browser={openAuthSessionAsync:async()=>config.hang==='browser'?never():{type:'success',url:'anyvideotranslate://sso-callback?rotating_token_nonce=controlled'},
    dismissAuthSession:()=>{}};
  const base={
    react:R,'react/jsx-runtime':JSX,'react-native':RN,'react-native-svg':SVG,'react-native-safe-area-context':SA,
    '@/constants/translationStyles':S,'@/components/KeyboardAwareScroll':{KeyboardAwareScrollView:RN.ScrollView,TextInput:RN.TextInput},
    '@clerk/expo':{useAuth:()=>({isLoaded:true}),useSignIn:()=>({signIn:raw,fetchStatus:'fetching'}),useSignUp:()=>({signUp:signup,fetchStatus:'fetching'}),useClerk:()=>clerk},
    'expo-linking':{createURL:()=> 'anyvideotranslate://sso-callback'},'expo-web-browser':browser,
    '@/lib/nativeAppIdentity':{nativeAuthScheme:()=> 'anyvideotranslate'},
    '@/lib/authDiagnostics':{
      newAuthReference:()=>`AVT-${(++reference).toString(16).toUpperCase().padStart(12,'0')}`,
      recordAuthFailure:async(...args)=>{log.diagnostics.push(args);if(config.diagnosticsHang)return never();return args[3];},
    },
  };
  function load(key){
    if(cache[key])return cache[key];
    const exp={};cache[key]=exp;
    const aliases={
      '@/lib/authAttempt':'attempt','./authAttempt':'attempt',
      '@/lib/authSession':'session','@/lib/authMessages':'messages',
      '@/lib/useInstrumentedGoogleSSO':'sso','@/components/GoogleSignInButton':'google','./GoogleSignInButton':'google',
    };
    new Function('require','exports','setTimeout','clearTimeout',code[key])(name=>{
      if(name in base)return base[name];if(name in aliases)return load(aliases[name]);throw Error(`Missing auth fixture module ${name}`);
    },exp,(fn,ms)=>setTimeout(fn,ms===20000?config.stepMs:ms),clearTimeout);
    return exp;
  }
  const Dialog=load('dialog').AuthDialog,Welcome=load('welcome').WelcomeBackSheet,Popup=load('popup').NoMinutesPopup;
  function Harness(){
    const [mode,set]=R.useState('closed');setMode=set;
    log.mode=mode;
    const success=()=>{log.successes.push(active);set('closed');};
    return h(RN.View,{style:{flex:1}},
      h(RN.Text,{style:{fontSize:11,padding:4,color:S.C.grey}},'Controlled native auth UI · mock SDK · 20s clock accelerated'),
      h(Dialog,{visible:mode==='email',onClose:success}),
      h(Welcome,{visible:mode==='welcome',onContinueGuest:()=>set('popup'),onEmail:()=>set('email'),onSignedIn:success}),
      h(Popup,{visible:mode==='popup',onOkay:()=>set('guest')}),
      mode==='guest'&&h(RN.Text,{testID:'guest-zero'},'Translate · 0:00'),
    );
  }
  document.querySelector('#root').style.display='none';
  document.querySelector('#auth-review')?.remove();
  const el=document.createElement('div');el.id='auth-review';el.style.cssText='position:fixed;inset:0;background:#FAF6F0;display:flex';
  document.body.appendChild(el);
  D.createRoot(el).render(h(SA.SafeAreaProvider,{initialMetrics:{frame:{x:0,y:0,width:430,height:932},insets:{top:0,left:0,right:0,bottom:0}}},h(Harness)));
  window.__authReview={log,config,mode:mode=>setMode(mode),signedOut:()=>load('session').cleanSignOut(async()=>{active=null;log.signedOut++;},async()=>{await raw.reset();await signup.reset();})};
}
