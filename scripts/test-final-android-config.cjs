const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const { createRequire } = require('node:module');
const { runInNewContext } = require('node:vm');
const configFactory = require('../artifacts/blank-expo-app/app.config.js');
const appRequire = createRequire(require.resolve('../artifacts/blank-expo-app/app.config.js'));
const testProfile = JSON.parse(readFileSync('artifacts/blank-expo-app/eas.json')).build['final-unpublished-test'];
const testModule = { exports: {} };
runInNewContext(readFileSync('artifacts/blank-expo-app/app.config.js', 'utf8'), {
  module: testModule, process, URL,
  require: name => name === './.expo/android-unpublished-auth.json'
    ? { apiBase: testProfile.env.EXPO_PUBLIC_TRANSLATION_API_BASE, clerkPublishableKey: 'pk_test_fixture' } : appRequire(name),
});
const legacy = JSON.parse(readFileSync('artifacts/blank-expo-app/app.json')).expo;
const profiles = JSON.parse(readFileSync('artifacts/blank-expo-app/eas.json')).build;
function env(profile) {
  const p = profiles[profile];
  return { ...(p.extends ? env(p.extends) : {}), ...p.env };
}
function config(profile, overrides = {}) {
  const keys = ['EXPO_PUBLIC_APP_VARIANT', 'EXPO_PUBLIC_STANDALONE_BUILD',
    'EXPO_PUBLIC_LOCAL_API_TEST', 'EXPO_PUBLIC_TRANSLATION_API_BASE', 'EXPO_PUBLIC_UNPUBLISHED_TEST_BUILD', 'EAS_BUILD_PROFILE'];
  const original = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  try {
    for (const key of keys) delete process.env[key];
    Object.assign(process.env, env(profile), overrides);
    const factory = process.env.EXPO_PUBLIC_UNPUBLISHED_TEST_BUILD === '1' ? testModule.exports : configFactory;
    return factory({ config: structuredClone(legacy) });
  } finally {
    for (const key of keys) {
      if (original[key] === undefined) delete process.env[key];
      else process.env[key] = original[key];
    }
  }
}
test('legacy package, version, scheme and EAS project remain unchanged', () => {
  for (const profile of ['share-test', 'share-usb-test', 'standalone-test']) {
    const c = config(profile);
    assert.deepEqual(c.android, legacy.android);
    assert.equal(c.scheme, 'any-video-translate');
    assert.deepEqual(c.extra.eas, legacy.extra.eas);
    assert.equal(c.extra.androidAppVariant, undefined);
    assert.equal(c.extra.revenueCatOffering, undefined);
  }
});
test('final APK/AAB select new package, distinct callback and new app billing', () => {
  for (const profile of ['final-internal', 'final-production', 'final-live-test']) {
    const c = config(profile);
    assert.equal(c.android.package, 'com.anyvideotranslate.app');
    assert.equal(c.android.versionCode, 21);
    assert.equal(c.version, '1.0.3');
    assert.equal(c.scheme, 'anyvideotranslate');
    assert.equal(c.extra.nativeAuthScheme, 'anyvideotranslate');
    assert.equal(c.extra.revenueCatOffering, 'android_final');
    assert(c.extra.revenueCatAndroidApiKey.startsWith('goog_'));
    assert.notEqual(c.extra.revenueCatAndroidApiKey, env('standalone-test').EXPO_PUBLIC_REVENUECAT_ANDROID_API_KEY);
    assert.equal(c.extra.androidAppVariant, 'final');
    assert.equal(c.extra.clerkProxyUrl, 'https://anyvideotranslate.com/api/__clerk');
    assert(c.extra.clerkPublishableKey.startsWith('pk_live_'));
    assert.equal(env(profile).EXPO_PUBLIC_TRANSLATION_API_BASE, 'https://anyvideotranslate.com/api/translation');
    assert.deepEqual(c.android.permissions, ['android.permission.INTERNET', 'com.android.vending.BILLING']);
    for (const permission of ['CAMERA', 'USE_BIOMETRIC', 'USE_FINGERPRINT', 'RECORD_AUDIO', 'ACCESS_COARSE_LOCATION', 'ACCESS_FINE_LOCATION',
      'SYSTEM_ALERT_WINDOW', 'READ_EXTERNAL_STORAGE', 'WRITE_EXTERNAL_STORAGE', 'VIBRATE']) {
      assert(c.android.blockedPermissions.includes(`android.permission.${permission}`));
    }
  }
});
test('final production uses store AAB and its own update channel', () => {
  assert.equal(profiles['final-production'].distribution, 'store');
  assert.equal(profiles['final-production'].android.buildType, 'app-bundle');
  assert.notEqual(profiles['final-production'].channel, profiles['final-internal'].channel);
});
test('final builds cannot use local API/USB relay', () => {
  assert.throws(() => config('final-internal', { EXPO_PUBLIC_LOCAL_API_TEST: '1' }), /USB/);
  assert.throws(() => config('final-internal', { EXPO_PUBLIC_STANDALONE_BUILD: '0' }), /standalone/);
  assert.throws(() => config('final-internal', { EXPO_PUBLIC_TRANSLATION_API_BASE: 'http://localhost' }), /HTTPS/);
  assert.throws(() => config('final-internal', { EXPO_PUBLIC_TRANSLATION_API_BASE: 'https://old.replit.app/api/translation' }), /canonical/);
});

test('unpublished build uses development authentication, separate update channel and the approved HTTPS test API only', () => {
  const c = config('final-unpublished-test');
  assert.equal(c.android.versionCode, 21);
  assert.equal(c.android.package, 'com.anyvideotranslate.app');
  assert.equal(c.extra.unpublishedTestBuild, true);
  assert.equal(c.extra.clerkPublishableKey, 'pk_test_fixture');
  assert.equal(c.extra.clerkProxyUrl, undefined, 'Development Clerk must not use the production-only proxy');
  assert.equal(c.extra.translationApiBase, testProfile.env.EXPO_PUBLIC_TRANSLATION_API_BASE);
  assert(new URL(c.extra.translationApiBase).hostname.endsWith('.replit.dev'));
  assert.notEqual(profiles['final-unpublished-test'].channel, profiles['final-production'].channel);
  assert.throws(() => config('final-unpublished-test', {
    EXPO_PUBLIC_TRANSLATION_API_BASE: 'https://anyvideotranslate.com/api/translation',
  }), /dedicated development profile/);
  assert.throws(() => config('final-unpublished-test', { EAS_BUILD_PROFILE: 'final-production' }), /dedicated development profile/);
  assert.throws(() => config('final-unpublished-test', { EXPO_PUBLIC_LOCAL_API_TEST: '1' }), /USB/);
  assert.throws(() => config('final-unpublished-test', { EXPO_PUBLIC_UNPUBLISHED_TEST_BUILD: '0' }), /canonical/);
});

test('live test profile uses production environment and disables unpublished mode', () => {
  assert.equal(profiles['final-live-test'].environment, 'production');
  assert.equal(env('final-live-test').EXPO_PUBLIC_UNPUBLISHED_TEST_BUILD, '0');
  assert.equal(config('final-live-test').extra.unpublishedTestBuild, undefined, 'Live builds omit the unpublished-only marker');
  assert.notEqual(profiles['final-live-test'].channel, profiles['final-unpublished-test'].channel);
});
