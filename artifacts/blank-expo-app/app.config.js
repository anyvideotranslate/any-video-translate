const { publishableKeyFromHost } = require('@clerk/shared/keys');

module.exports = ({ config }) => {
  const finalAndroid = process.env.EXPO_PUBLIC_APP_VARIANT === 'android-final';
  const finalConfig = finalAndroid ? require('./android-final.json') : null;
  const standalone = process.env.EXPO_PUBLIC_STANDALONE_BUILD === '1';
  const apiBase = process.env.EXPO_PUBLIC_TRANSLATION_API_BASE;
  const unpublishedTest = process.env.EXPO_PUBLIC_UNPUBLISHED_TEST_BUILD === '1';
  const testProfile = require('./eas.json').build['final-unpublished-test'];
  if (unpublishedTest && (!finalAndroid || apiBase !== testProfile.env.EXPO_PUBLIC_TRANSLATION_API_BASE ||
      process.env.EAS_BUILD_PROFILE === 'final-production')) {
    throw new Error('Unpublished Android tests require their dedicated development profile.');
  }
  const testAuth = unpublishedTest ? require('./.expo/android-unpublished-auth.json') : null;
  if (unpublishedTest && (testAuth.apiBase !== apiBase || !testAuth.clerkPublishableKey?.startsWith('pk_test_'))) {
    throw new Error('Prepare matching development authentication before building the unpublished APK.');
  }
  if (standalone && (!apiBase || !apiBase.startsWith('https://'))) {
    throw new Error('Standalone Android builds require the published HTTPS API.');
  }
  const origin = standalone ? new URL(apiBase).origin : undefined;
  if (finalAndroid && (!standalone || process.env.EXPO_PUBLIC_LOCAL_API_TEST === '1')) {
    throw new Error('Final Android requires standalone HTTPS mode, never the USB test relay.');
  }
  if (finalAndroid && !unpublishedTest && apiBase !== 'https://anyvideotranslate.com/api/translation') {
    throw new Error('Final Android requires the canonical production API at https://anyvideotranslate.com/api/translation.');
  }
  if (finalAndroid && (!finalConfig.revenueCatPublicKey.startsWith('goog_') ||
      finalConfig.packageName !== 'com.anyvideotranslate.app')) {
    throw new Error('Final Android billing/package configuration is incomplete.');
  }
  return ({
  ...config,
  ...(finalAndroid ? {
    version: finalConfig.version,
    scheme: finalConfig.scheme,
    android: {
      ...config.android,
      package: finalConfig.packageName,
      versionCode: finalConfig.versionCode,
      permissions: ['android.permission.INTERNET', 'com.android.vending.BILLING'],
      // Uploads use SAF/share URI grants, not recording, location, overlays or
      // broad filesystem access. No application code uses vibration/haptics.
      blockedPermissions: [
        'android.permission.CAMERA',
        'android.permission.USE_BIOMETRIC',
        'android.permission.USE_FINGERPRINT',
        'android.permission.RECORD_AUDIO',
        'android.permission.ACCESS_COARSE_LOCATION',
        'android.permission.ACCESS_FINE_LOCATION',
        'android.permission.SYSTEM_ALERT_WINDOW',
        'android.permission.READ_EXTERNAL_STORAGE',
        'android.permission.WRITE_EXTERNAL_STORAGE',
        'android.permission.READ_MEDIA_AUDIO',
        'android.permission.READ_MEDIA_IMAGES',
        'android.permission.READ_MEDIA_VIDEO',
        'android.permission.READ_MEDIA_VISUAL_USER_SELECTED',
        'android.permission.VIBRATE',
      ],
    },
  } : {}),
  extra: {
    ...config.extra,
    ...(finalAndroid ? {
      androidAppVariant: 'final',
      nativeAuthScheme: finalConfig.scheme,
      revenueCatAndroidApiKey: finalConfig.revenueCatPublicKey,
      revenueCatOffering: finalConfig.offering,
      translationApiBase: apiBase,
      ...(unpublishedTest ? { unpublishedTestBuild: true, translationApiBase: apiBase } : {}),
    } : {}),
    // Replit-managed Clerk keeps this as a shared secret, but publishable keys
    // are safe to expose to the native client through its app manifest.
    clerkPublishableKey: unpublishedTest ? testAuth.clerkPublishableKey : standalone
      ? publishableKeyFromHost(new URL(origin).hostname)
      : process.env.CLERK_PUBLISHABLE_KEY || process.env.EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY,
    clerkProxyUrl: unpublishedTest ? undefined : standalone ? `${origin}/api/__clerk` : process.env.EXPO_PUBLIC_CLERK_PROXY_URL,
  },
  plugins: [
    ...(config.plugins ?? []),
    'expo-secure-store',
    ...(process.env.EXPO_PUBLIC_LOCAL_API_TEST === '1' ? ['./plugins/withAndroidLocalTest'] : []),
  ],
  });
};