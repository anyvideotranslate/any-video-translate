import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';

const read = name => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');
function load(source, dependencies, globals = {}) {
  const exports = {};
  runInNewContext(ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText, { exports, require(name) {
    assert(name in dependencies, `Unexpected dependency ${name}`);
    return dependencies[name];
  }, AbortSignal, Date, ...globals });
  return exports;
}
function sessionFixture({ transferred = true, gift = false, storedTransferred = null, fail = false, creditsFailures = 0 } = {}) {
  const store = new Map();
  const sessionKey = 'avt.guest.session.https___test.example_api';
  if (storedTransferred !== null) {
    store.set(sessionKey, JSON.stringify({ token: 'avtguest.old', expires: Date.now() + 100000,
      trialTransferred: storedTransferred }));
    store.set(`${sessionKey}.gift`, '1');
  }
  const calls = [];
  const storage = {
    getItem: async key => store.get(key) ?? null,
    setItem: async (key, value) => { store.set(key, value); },
    removeItem: async key => { store.delete(key); },
  };
  const api = load(read('lib/guestTrial.ts'), {
    'expo-application': { getAndroidId: () => 'same-device-after-reinstall' },
    'expo-crypto': {}, 'expo-secure-store': { getItemAsync: storage.getItem,
      setItemAsync: storage.setItem, deleteItemAsync: storage.removeItem },
    '@react-native-async-storage/async-storage': storage,
    'react-native': { Platform: { OS: 'android' } },
    './translation': { apiBase: () => 'https://test.example/api/translation', messageFromResponse: () => 'RAW SERVER ERROR' },
    './auth': {}, '@clerk/expo': {},
  }, { fetch: async (url, options) => {
    calls.push({ url, options });
    if (fail) throw Error('RAW NETWORK ERROR');
    if (url.endsWith('/credits') && creditsFailures-- > 0) throw Error('RAW NETWORK ERROR');
    return { ok: true, json: async () => ({ unit_version: 2, available: transferred ? 0 : 300,
      trialTransferred: transferred }), text: async () => JSON.stringify({
      token: 'avtguest.returning', trialTransferred: transferred, giftGranted: gift,
    }) };
  } });
  return { api, store, calls };
}

test('reinstall after transfer gets a zero-funded session, no gift, and no new transfer on sign-in', async () => {
  const f = sessionFixture();
  assert.deepEqual(JSON.parse(JSON.stringify(await f.api.prepareGuestEntry())), { trialTransferred: true, gift: false });
  const body = JSON.parse(f.calls[0].options.body);
  assert.equal(body.allowTransferred, true);
  assert.equal(body.deviceId, 'same-device-after-reinstall');
  assert.equal(await f.api.existingGuestToken(), null);
  assert.equal(await f.api.consumeGuestGiftNotice(), false);
  assert.equal(await f.api.getGuestToken(), 'avtguest.returning');
});

test('a restored pre-transfer token is replaced and a stale gift popup is suppressed', async () => {
  const f = sessionFixture({ storedTransferred: false });
  assert.equal((await f.api.prepareGuestEntry()).gift, false);
  assert.equal(f.calls.filter(c => c.url.endsWith('/session')).length, 1);
  assert.equal(await f.api.existingGuestToken(), null);
  assert.equal(await f.api.consumeGuestGiftNotice(), false);
  assert.equal(await f.api.getGuestToken(), 'avtguest.returning');
});

test('a genuine first gift appears once, while a failed check retains its notice for retry', async () => {
  const f = sessionFixture({ transferred: false, gift: true, creditsFailures: 1 });
  await assert.rejects(f.api.prepareGuestEntry(), /RAW NETWORK ERROR/);
  assert.equal((await f.api.prepareGuestEntry()).gift, true);
  assert.equal((await f.api.prepareGuestEntry()).gift, false);
  assert.equal(await f.api.existingGuestToken(), 'avtguest.returning');
  await f.api.clearGuestSessionAfterTransfer();
  assert.equal(await f.api.existingGuestToken(), null);
});

// Execute the app's actual callbacks with isolated state, without provider calls.
function indexCallback(name, bindings) {
  const source = ts.createSourceFile('index.tsx', read('app/index.tsx'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let callback;
  const visit = node => {
    if (ts.isVariableDeclaration(node) && node.name.getText(source) === name) callback = node.initializer.arguments[0];
    ts.forEachChild(node, visit);
  };
  visit(source);
  assert(callback, `${name} callback not found`);
  const compiled = ts.transpileModule(`const callback = ${callback.getText(source)};`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  return new Function(...Object.keys(bindings), compiled + '\nreturn callback;')(...Object.values(bindings));
}

function entryFixture({ shared = false, fail = false } = {}) {
  const state = { welcome: false, gift: false, finished: false, queued: [], authOpened: false };
  const bindings = {
    guestStarting: false, setGuestStarting() {}, setGuestStartError(value) { state.error = value; },
    prepareGuestEntry: async () => {
      if (fail) throw Error('RAW PROVIDER ERROR');
      return { trialTransferred: true, gift: false };
    },
    onboarding: { finish() { state.finished = true; } },
    setInfoPage(value) { state.page = value; }, setTab(value) { state.tab = value; },
    setGiftVisible(value) { state.gift = value; }, setWelcomeBackVisible(value) { state.welcome = value; },
    Platform: { OS: 'android' }, authLoaded: true, isSignedIn: false,
    queueOwnerKey: 'guest', activeQueueOwnerRef: { current: 'guest' },
    preferencesReady: true, queueOwnerReady: true,
    setMessage(value) { state.message = value; },
    mediaTypeFrom: () => 'video', enqueueMedia(media, owner) { state.queued.push({ media, owner }); },
    setPendingShares() { throw Error('Ready share must not be lost'); }, setSignInShare() {},
  };
  return { state, run: indexCallback(shared ? 'onIncomingShare' : 'startGuest', bindings) };
}

test('Start translating opens Welcome back instead of blocking or granting a second gift', async () => {
  const f = entryFixture();
  await f.run();
  assert.equal(f.state.finished, true);
  assert.equal(f.state.tab, 'Translate');
  assert.equal(f.state.welcome, true);
  assert.equal(f.state.gift, false);
  assert.equal(f.state.error, null);
});

test('first-launch shared file reaches guest Translate without a welcome or gift popup', async () => {
  const f = entryFixture({ shared: true });
  const share = { uri: 'file:///cache/shared.mp4', mimeType: 'video/mp4', name: 'shared.mp4' };
  f.run(share);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.state.finished, true);
  assert.equal(f.state.tab, 'Translate');
  assert.equal(f.state.queued[0].media.uri, share.uri);
  assert.equal(f.state.queued[0].owner, 'guest');
  assert.equal(f.state.welcome, false);
  assert.equal(f.state.gift, false);
});

test('onboarding failures never expose raw exceptions and offer an explicit retry', async () => {
  const f = entryFixture({ fail: true });
  await f.run();
  assert.equal(f.state.finished, false);
  assert.match(f.state.error, /connection and try again/);
  assert.doesNotMatch(f.state.error, /RAW/);
  assert.match(read('components/AndroidOnboarding.tsx'), /accessibilityLabel="Try again"/);
  assert.doesNotMatch(read('components/AndroidOnboarding.tsx'), /B3261E|color: C.alert/);
});

test('welcome sheet offers working Google, email and zero-balance guest exits', () => {
  const jsx = (type, props) => ({ type, props });
  const { WelcomeBackSheet } = load(read('components/WelcomeBackSheet.tsx'), {
    react: { useState: () => [false, () => {}] }, 'react/jsx-runtime': { jsx, jsxs: jsx },
    'react-native': { ...Object.fromEntries(['Modal', 'Pressable', 'Text', 'View'].map(x => [x, x])),
      StyleSheet: { create: x => x } },
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ bottom: 24 }) },
    './GoogleSignInButton': { GoogleSignInButton: 'Google' },
    '@/constants/translationStyles': { C: {}, F: {} },
  });
  let guest = 0, email = 0, signedIn = 0;
  const tree = WelcomeBackSheet({ visible: true, onContinueGuest: () => guest++,
    onEmail: () => email++, onSignedIn: () => signedIn++ });
  const all = node => Array.isArray(node) ? node.flatMap(all) :
    node && typeof node === 'object' ? [node, ...all(node.props?.children)] : [];
  const nodes = all(tree);
  const text = node => all(node).filter(n => n.type === 'Text').map(n => n.props.children).join('');
  assert(nodes.some(n => text(n) === 'Welcome back'));
  assert(nodes.some(n => text(n) === 'Your free minutes and videos are saved in your account.'));
  nodes.find(n => n.type === 'Pressable' && text(n) === 'Continue without signing in').props.onPress();
  nodes.find(n => n.type === 'Pressable' && text(n) === 'Sign in with email').props.onPress();
  const google = nodes.find(n => n.type === 'Google');
  assert.equal(google.props.primary, true);
  google.props.onSuccess();
  assert.deepEqual({ guest, email, signedIn }, { guest: 1, email: 1, signedIn: 1 });
});
