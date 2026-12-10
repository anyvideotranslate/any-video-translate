const { withMainActivity } = require('expo/config-plugins');

module.exports = function withShareDelivery(config) {
  return withMainActivity(config, (configuration) => {
    const source = configuration.modResults.contents;
    if (configuration.modResults.language !== 'kt') {
      throw new Error('Share delivery requires a Kotlin MainActivity');
    }
    if (source.includes('ShareDeliveryStore.capture(')) return configuration;

    const onCreate = /override fun onCreate\(savedInstanceState: Bundle\?\) \{/;
    if (!onCreate.test(source)) {
      throw new Error('Could not find MainActivity.onCreate for share delivery');
    }
    let updated = source.replace(onCreate, (match) =>
      `${match}\n    expo.modules.sharedelivery.ShareDeliveryStore.capture(this, intent)`
    );
    const override = `
  override fun onNewIntent(intent: android.content.Intent) {
    expo.modules.sharedelivery.ShareDeliveryStore.capture(this, intent)
    super.onNewIntent(intent)
  }
`;
    if (updated.includes('override fun onNewIntent(')) {
      throw new Error('MainActivity already overrides onNewIntent; merge share capture manually');
    }
    const lastBrace = updated.lastIndexOf('}');
    if (lastBrace < 0) throw new Error('Could not insert MainActivity.onNewIntent');
    updated = `${updated.slice(0, lastBrace)}${override}${updated.slice(lastBrace)}`;
    configuration.modResults.contents = updated;
    return configuration;
  });
};