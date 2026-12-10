import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';
const ts = createRequire(import.meta.url)('typescript');
const read = f => readFile(new URL(`../${f}`, import.meta.url), 'utf8');
function load(source, dependencies) {
  const exports = {};
  runInNewContext(ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText, {
    exports, require(name) { assert(name in dependencies, `Unexpected dependency ${name}`); return dependencies[name]; },
    setInterval, clearInterval, URL,
  });
  return exports;
}
function hooks() {
  const values = []; const effects = []; let cursor = 0;
  const react = {
    useState(initial) {
      const i = cursor++;
      if (!(i in values)) values[i] = typeof initial === 'function' ? initial() : initial;
      return [values[i], v => { values[i] = typeof v === 'function' ? v(values[i]) : v; }];
    },
    useRef(initial) { return react.useState(() => ({ current: initial }))[0]; },
    useCallback(fn) { return fn; },
    useEffect(fn, deps) {
      const i = cursor++;
      if (!values[i] || deps.some((d, n) => d !== values[i][n])) {
        values[i] = deps; effects.push(fn);
      }
    },
  };
  return { react, render(fn) { cursor = 0; return fn(); }, flush() { while (effects.length) effects.shift()(); } };
}
const tick = () => new Promise(resolve => setImmediate(resolve));
const jsx = (type, props) => ({ type, props });
const text = n => Array.isArray(n) ? n.map(text).join('') :
  n && typeof n === 'object' ? text(n.props?.children) : typeof n === 'string' ? n : '';
function all(n) {
  if (Array.isArray(n)) return n.flatMap(all);
  return n && typeof n === 'object' ? [n, ...all(n.props?.children)] : [];
}
const messages = load(await read('lib/authMessages.ts'), {});
const authSource = await read('components/AuthDialog.tsx');
function authFixture() {
  const h = hooks(); let closed = 0; const urls = [];
  const signIn = {
    status: 'complete', password: async () => ({}), finalize: async () => { closed++; return {}; },
    reset: async () => ({}), create: async () => ({}),
    mfa: { sendEmailCode: async () => ({}), verifyEmailCode: async () => ({}) },
  };
  const signUp = {
    status: 'missing_requirements', create: async () => ({}),
    reset: async () => ({}), finalize: async () => { closed++; return {}; },
    verifications: { sendEmailCode: async () => ({}), verifyEmailCode: async () => { signUp.status = 'complete'; return {}; } },
  };
  const { AuthDialog } = load(authSource, {
    react: h.react, 'react/jsx-runtime': { jsx, jsxs: jsx },
    'react-native': { ...Object.fromEntries(['ActivityIndicator', 'Modal', 'Pressable', 'Text', 'View'].map(x => [x, x])),
      Platform: { OS: 'android' }, Linking: { openURL: async url => { urls.push(url); } } },
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 24, bottom: 16 }) },
    '@clerk/expo': { useAuth: () => ({ isLoaded: true }), useSignIn: () => ({ signIn }), useSignUp: () => ({ signUp }) },
    '@/components/KeyboardAwareScroll': { KeyboardAwareScrollView: 'Scroll', TextInput: 'Input' },
    '@/constants/translationStyles': { C: {}, F: {} },
    '@/components/GoogleSignInButton': { GoogleSignInButton: 'Google' },
    '@/lib/authMessages': messages,
  });
  const render = () => h.render(() => AuthDialog({ visible: true, onClose() {} }));
  const input = (label, value) => all(render()).find(n => n.props?.accessibilityLabel === label).props.onChangeText(value);
  const button = label => all(render()).find(n => n.type === 'Pressable' && text(n) === label);
  return { render, input, button, signIn, signUp, urls, closed: () => closed };
}
test('email/password sign-in completes and double taps submit only once', async () => {
  const f = authFixture(); let release; let calls = 0;
  f.signIn.password = () => { calls++; return new Promise(r => { release = r; }); };
  f.input('Email address', 'test@example.invalid'); f.input('Password', 'not-a-real-password');
  const b = f.button('Continue'); b.props.onPress(); b.props.onPress();
  assert.equal(calls, 1); assert(text(f.render()).includes('Please wait'));
  release({}); await tick(); assert.equal(f.closed(), 1);
});
test('signup sends/verifies email code, exposes resend and finalizes only after verification', async () => {
  const f = authFixture(); f.button('New here? Create account').props.onPress();
  f.input('Email address', 'new@example.invalid'); f.input('Password', 'not-a-real-password');
  f.button('Create account').props.onPress(); await tick();
  assert(f.button('Resend code')); assert.equal(f.closed(), 0);
  f.input('Email verification code', '000000'); f.button('Verify email').props.onPress(); await tick();
  assert.equal(f.closed(), 1);
});
test('existing-email signup routes to sign-in, retaining the email without exposing raw errors', async () => {
  const f = authFixture(); f.button('New here? Create account').props.onPress();
  f.input('Email address', 'existing@example.invalid'); f.input('Password', 'not-a-real-password');
  f.signUp.create = async () => ({ error: { errors: [{ code: 'form_identifier_exists', message: 'RAW SECRET INTERNAL ERROR' }] } });
  f.button('Create account').props.onPress(); await tick();
  assert(f.button('Continue')); assert.match(text(f.render()), /already have an account/);
  assert(!text(f.render()).includes('RAW SECRET'));
  assert.equal(all(f.render()).find(n => n.props?.accessibilityLabel === 'Email address').props.value, 'existing@example.invalid');
});
test('unknown email on sign-in routes to signup and preserves email', async () => {
  const f = authFixture(); f.input('Email address', 'unknown@example.invalid'); f.input('Password', 'not-a-real-password');
  f.signIn.password = async () => ({ error: { errors: [{ code: 'form_identifier_not_found' }] } });
  f.button('Continue').props.onPress(); await tick();
  assert(f.button('Create account')); assert.match(text(f.render()), /No account found/);
  assert.equal(all(f.render()).find(n => n.props?.accessibilityLabel === 'Email address').props.value, 'unknown@example.invalid');
});
test('legal links open the existing public website', async () => {
  const f = authFixture(); f.button('New here? Create account').props.onPress();
  for (const label of ['Terms', 'Privacy Policy']) all(f.render()).find(n => n.props?.accessibilityRole === 'link' && text(n) === label).props.onPress();
  await tick(); assert.deepEqual(f.urls, ['https://anyvideotranslate.com/terms', 'https://anyvideotranslate.com/privacy']);
});
test('wrong/expired codes and network errors are friendly; raw errors never leak', () => {
  assert.match(messages.friendlyAuthError({ errors: [{ code: 'verification_expired' }] }, 'Try again'), /expired/);
  assert.match(messages.friendlyAuthError({ errors: [{ code: 'form_code_incorrect' }] }, 'Try again'), /Try again|not correct/);
  assert.equal(messages.friendlyAuthError({ message: 'PRIVATE INTERNAL DETAILS' }, 'Try again'), 'Try again');
});
test('first-launch flag is installation-wide and survives sign-out/update', async () => {
  const h = hooks(); const store = new Map();
  const deps = { react: h.react, 'react-native': { Platform: { OS: 'android' } },
    '@react-native-async-storage/async-storage': { getItem: async k => store.get(k), setItem: async (k, v) => store.set(k, v) } };
  const mod = load(await read('hooks/useAndroidOnboarding.ts'), deps);
  const render = (signed = false) => h.render(() => mod.useAndroidOnboarding(true, signed));
  render(); h.flush(); await tick(); assert.equal(render().visible, true);
  render().onViewed(); await tick(); assert.equal(store.get(mod.ONBOARDING_SEEN_KEY), '1');
  render().finish(); assert.equal(render().visible, false);
  render(true); h.flush(); assert.equal(render(false).visible, false);
  const h2 = hooks();
  const reloaded = load(await read('hooks/useAndroidOnboarding.ts'), { ...deps, react: h2.react });
  h2.render(() => reloaded.useAndroidOnboarding(true, false)); h2.flush(); await tick();
  assert.equal(h2.render(() => reloaded.useAndroidOnboarding(true, false)).visible, false);
});
test('cold share bypass wins the race with first-launch storage loading', async () => {
  const h = hooks(); let release;
  const mod = load(await read('hooks/useAndroidOnboarding.ts'), {
    react: h.react, 'react-native': { Platform: { OS: 'android' } },
    '@react-native-async-storage/async-storage': {
      getItem: () => new Promise(r => { release = r; }), setItem: async () => {},
    },
  });
  let state = h.render(() => mod.useAndroidOnboarding(false, false)); h.flush();
  state.finish(); release(null); await tick();
  state = h.render(() => mod.useAndroidOnboarding(true, false));
  assert.equal(state.visible, false);
});
test('cold share waits for auth initialization then stages for guest without opening sign-in or starting paid work', async () => {
  const index = await read('app/index.tsx');
  assert.match(index, /setSignInShare\(previous => previous \?\? share\)/);
  assert.match(index, /!signInShare \|\| !authLoaded \|\| !queueOwnerReady \|\| !preferencesReady/);
  assert.match(index, /Platform\.OS === 'android' && !authLoaded/);
  assert.match(index, /prepareGuestEntry\(\)\.then\(\(\{ gift \}\)/);
  assert.match(index, /transferGuestAccount\(getToken\)/);
  assert.doesNotMatch(index, /else if \(signInShare\) \{\s*setAuthVisible\(true\)/);
  assert.match(index, /setSignInShare\(null\);\s+onIncomingShare\(share\)/);
  assert.match(index, /onboarding\.visible && shareIntakeReady && !authVisible && !welcomeBackVisible/);
  assert.match(index, /authVisible && \(Platform\.OS !== 'android' \|\| \(authLoaded && !isSignedIn\)\)/);
  const share = await read('components/IncomingShareController.tsx');
  assert.match(share, /\.finally\(\(\) => onReadyRef\.current\?\.\(\)\)/);
});
test('three pages use swipe, Next, clickable dots, no Skip, exact translations and real local audio', async () => {
  const source = await read('components/AndroidOnboarding.tsx');
  assert.match(source, /horizontal pagingEnabled/); assert.match(source, /onMomentumScrollEnd=\{onEnd\}/);
  assert.doesNotMatch(source, /onboarding-skip|Skip to sign in|>Skip</);
  assert.match(source, /onPress=\{\(\) => goTo\(page \+ 1\)\}/);
  assert.match(source, /setInterval/); assert.match(source, /if \(!active \|\| wantPlay\) return/);
  const data = await read('components/onboardingData.ts');
  const home = await readFile(new URL('../../avt-website/src/components/home-v2/HomeV2.tsx', import.meta.url), 'utf8');
  const translations = [...data.matchAll(/text: '([^']+)'/g)];
  assert.equal(translations.length, 5);
  for (const quote of translations) assert(home.includes(quote[1]), quote[1]);
  for (const lang of ['en', 'hi', 'id', 'yo', 'ar']) assert((await readFile(new URL(`../assets/audio/home-demo/${lang}.m4a`, import.meta.url))).length > 1000);
});

test('native Google cancellation stays on screen without an error; new/existing sessions activate exactly once', async () => {
  const source = await read('components/GoogleSignInButton.tsx');
  for (const kind of ['cancel', 'throw-cancel', 'signIn', 'signUp', 'incomplete']) {
    const h = hooks(); let activated = 0; let success = 0;
    const exports = load(source, {
      react: h.react, 'react/jsx-runtime': { jsx, jsxs: jsx },
      'react-native': { ...Object.fromEntries(['ActivityIndicator','Pressable','Text','View'].map(x => [x,x])), Platform: { OS: 'android' } },
      '@clerk/expo': {},
      '@/lib/authDiagnostics': { recordAuthFailure: async () => 'AVT-123456ABCDEF' },
      '@/lib/useInstrumentedGoogleSSO': { useInstrumentedGoogleSSO: () => async (redirectUrl, boundary) => {
        assert.equal(redirectUrl, 'anyvideotranslate://sso-callback');
        boundary('browser_open', 'not_started');
        if (kind === 'cancel') return { authSessionResult: { type: 'cancel' } };
        if (kind === 'throw-cancel') throw { code: 'ERR_CANCELED' };
        return { authSessionResult: { type: 'success' }, createdSessionId: 'fixture-session',
          [kind === 'signUp' ? 'signUp' : 'signIn']: { status: kind === 'incomplete' ? 'needs_identifier' : 'complete', createdSessionId: 'fixture-session' },
          setActive: async ({ session }) => { assert.equal(session, 'fixture-session'); activated++; },
        };
      } },
      'expo-linking': { createURL: () => 'anyvideotranslate://sso-callback' },
      'react-native-svg': { default: 'Svg', Path: 'Path' },
      '@/constants/translationStyles': { C: {}, F: {} },
      '@/lib/nativeAppIdentity': { nativeAuthScheme: () => 'anyvideotranslate' },
      '@/lib/authMessages': messages,
    });
    const render = () => h.render(() => {
      let n = exports.GoogleSignInButton({ visible: true, onSuccess: () => { success++; } });
      while (typeof n.type === 'function') n = n.type(n.props);
      return n;
    });
    const button = all(render()).find(n => n.type === 'Pressable');
    h.flush(); button.props.onPress(); button.props.onPress(); await tick();
    if (kind === 'signIn' || kind === 'signUp') {
      assert.equal(activated, 1); assert.equal(success, 1);
    } else {
      assert.equal(activated, 0); assert.equal(success, 0);
    }
    if (kind.includes('cancel')) assert(!all(render()).some(n => n.props?.accessibilityRole === 'alert'));
  }
});

test('instrumented Google flow preserves exact browser-return status when Clerk reload fails', async () => {
  const source = await read('lib/useInstrumentedGoogleSSO.ts');
  const error = { errors: [{ code: 'oauth_invalid_redirect_uri' }] };
  const boundaries = [];
  const mod = load(source, {
    '@clerk/expo': { useClerk: () => ({
      client: {
        signIn: {
          firstFactorVerification: { externalVerificationRedirectURL: new URL('https://accounts.example.test/oauth'), status: 'pending' },
          create: async () => {},
          reload: async () => { throw error; },
        },
        signUp: {},
      },
      setActive: async () => { throw Error('Must not activate on reload failure'); },
    }) },
    'expo-web-browser': { openAuthSessionAsync: async () => ({ type: 'success', url: 'anyvideotranslate://sso-callback?rotating_token_nonce=private-test-value' }) },
  });
  await assert.rejects(mod.useInstrumentedGoogleSSO()('anyvideotranslate://sso-callback',
    (step, status) => boundaries.push({ step, status })), e => e === error);
  assert.deepEqual(JSON.parse(JSON.stringify(boundaries)), [
    { step: 'browser_open', status: 'not_started' }, { step: 'return_to_app', status: 'success' },
  ]);
  assert(!JSON.stringify(boundaries).includes('private-test-value'));
});

test('approved design, gift dismissal, purchase return and build labels are wired without changing first-launch storage', async () => {
  const index = await read('app/index.tsx');
  const popup = await read('components/GuestGiftPopup.tsx');
  assert.match(index, /pendingPurchase\.current = true/);
  assert.match(index, /setAuthMode\('create-account'\)/);
  assert.match(index, /setTab\(pendingPurchase\.current \? 'Credits' : 'Translate'\)/);
  assert.match(index, /onStart=\{\(\) => \{ void startGuest\(\); \}\}/);
  assert.match(index, /setGiftVisible\(gift\)/);
  assert.match(popup, />Okay</);
  assert.doesNotMatch(popup, /Pick a video|onPickMedia/);
  const screens = await read('components/AndroidOnboarding.tsx');
  assert.doesNotMatch(screens, /Share any video straight|googleButton|onOtherWays/);
  assert.match(screens, /Start translating/);
  const data = await read('components/onboardingData.ts');
  assert.match(data, /LANG_CYCLE_MS = 1400/);
  for (const component of ['AccountPanel', 'SettingsPanel', 'MePanel']) assert.match(await read(`components/${component}.tsx`), /<BuildLabel/);
});
