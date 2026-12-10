const { withAndroidManifest } = require('expo/config-plugins');

// Only the USB-local test build may use cleartext HTTP over adb reverse.
module.exports = (config) =>
  withAndroidManifest(config, (configuration) => {
    configuration.modResults.manifest.application[0].$['android:usesCleartextTraffic'] = 'true';
    return configuration;
  });