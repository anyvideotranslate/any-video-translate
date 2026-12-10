// Isolated browser review of the real Credits controller and layout.
// Clerk, billing and account APIs are replaced; no money or real credits change.
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

export async function buildCreditsFixture() {
  const ts = createRequire(import.meta.url)('typescript');
  const source = await fs.readFile(new URL('../components/CreditsPanel.tsx', import.meta.url), 'utf8');
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const pricingCode = ts.transpileModule(
    await fs.readFile(new URL('../lib/minutePacks.ts', import.meta.url), 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.CommonJS } },
  ).outputText;
  const chipCode = ts.transpileModule(
    await fs.readFile(new URL('../components/CreditsChip.tsx', import.meta.url), 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } },
  ).outputText;
  return `(${mount.toString()})(${JSON.stringify(code)},${JSON.stringify(pricingCode)},${JSON.stringify(chipCode)})`;
}

function mount(code, pricingCode, chipCode) {
  const all = Array.from(__r.getModules().values()).map(m => m.publicModule?.exports).filter(Boolean);
  const R = all.find(e => e.createElement && e.useState);
  const D = all.find(e => e.createRoot);
  const RN = all.find(e => e.View && e.Pressable && e.StyleSheet);
  const S = all.find(e => e.C?.paper && e.F?.display);
  const L = all.find(e => e.CreditsLayout);
  const T = all.find(e => e.AppTabBar);
  const SA = all.find(e => e.SafeAreaProvider);
  const JSX = all.find(e => e.jsx && e.jsxs);
  const SVG = all.find(e => e.Circle && e.Path && e.default);
  const AB = all.find(e => e.AccountButton);
  const CS = all.find(e => e.ConfirmSheet);
  for (const [name, value] of Object.entries({ R, D, RN, S, L, T, SA, JSX, SVG, AB, CS })) {
    if (!value) throw Error(`Missing fixture dependency: ${name}`);
  }
  let scenario = 0;
  let options = { user: 'fixture-a', balance: 5, reserved: 0, noPrices: false, failBalance: false, history: 'rows' };
  let pending;
  const checks = { purchases: [], balanceReads: 0, starterChecks: 0 };
  const ids = ['avt_minutes_15', 'avt_minutes_60b', 'avt_minutes_150', 'avt_minutes_400'];
  const prices = ['$3.99', '$9.99', '$19.99', '$44.99']; // Fixture labels only, not a product catalog.
  const amounts = [3.99, 9.99, 19.99, 44.99];
  const getToken = async () => 'isolated-fixture-token';
  const SDK = {
    configure: () => {},
    logIn: async () => {},
    getOfferings: async () => ({
      current: { availablePackages: options.noPrices ? [] : ids.map((id, i) => ({
        identifier: id, product: { identifier: id, priceString: prices[i], price: amounts[i], currencyCode: 'USD' },
      })) },
    }),
    purchasePackage: item => {
      checks.purchases.push(item.identifier);
      return new Promise((resolve, reject) => { pending = { resolve, reject, id: item.identifier }; });
    },
  };
  const pricing = {};
  new Function('exports', pricingCode)(pricing);
  const mods = {
    '@/lib/minutePacks': pricing,
    react: R, 'react/jsx-runtime': JSX,
    'react-native': { ...RN, Platform: { ...RN.Platform, OS: 'android' } },
    'expo-constants': { __esModule: true, default: { executionEnvironment: 'standalone' } },
    'expo-application': { getAndroidId: () => 'isolated-fixture-device' },
    'react-native-purchases': { __esModule: true, default: SDK },
    '@clerk/expo': {
      useAuth: () => ({ isLoaded: true, isSignedIn: !!options.user, userId: options.user, getToken }),
      useUser: () => ({ user: options.user ? { id: options.user, primaryEmailAddress: { emailAddress: 'layout-preview@example.invalid' } } : null }),
    },
    '@/components/CreditsLayout': L,
    '@/components/GuestTrialPanel': { GuestTrialPanel: () => null },
    '@/lib/nativeAppIdentity': { finalAndroidBillingKey: () => undefined, selectedOffering: o => o?.current ?? null },
    '@/lib/auth': { useStableTokenGetter: f => f },
    '@/lib/account': { getAccount: async () => ({ userId: options.user, status: options.deleting ? 'deleting' : 'active' }) },
    '@/lib/credits': {
      claimStarterCredits: async () => { checks.starterChecks++; },
      ensureStarterMinutes: async () => { checks.starterChecks++; },
      notifyMinutesChanged: () => {},
      // Fixture rows only, labelled in the preview banner. Not real account records.
      getCreditHistory: async () => {
        if (options.history === 'error') throw Error('Example history error.');
        if (options.history === 'empty') return { items: [], purchaseHistoryAvailable: false };
        return { purchaseHistoryAvailable: true, items: [
          { date: '2025-03-14T10:12:00Z', description: 'Example: 60 minutes pack', minutes: 60, status: 'Completed', reference: 'AVT-3F9A2C' },
          { date: '2025-03-14T10:20:00Z', description: 'Example: translation into Hindi', minutes: -2, status: 'Completed', reference: 'AVT-7B01E4' },
          { date: '2025-03-13T18:02:00Z', description: 'Refund · Example: meeting.mp4', minutes: 4, status: 'Refunded', reference: 'AVT-A44D108899AA' },
          { date: '2025-03-12T09:41:00Z', description: 'Example: failed-call.mp4', minutes: 0, status: 'Failed', reference: 'AVT-0C5E9BBBBCCC' },
        ] };
      },
      getCredits: async () => {
        checks.balanceReads++;
        if (options.failBalance) throw Error('Example balance error. Please try again.');
        return { balance: options.balance, reserved: options.reserved, available: options.balance - options.reserved, unlimited: false, paidBalance: null, bonusGrants: [] };
      },
      getMinutesVersion: () => 0,
      subscribeMinutes: () => () => {},
    },
  };
  const req = name => {
    if (!mods[name]) throw Error(`Unexpected fixture dependency: ${name}`);
    return mods[name];
  };
  mods['react-native-svg'] = SVG;
  mods['@/constants/translationStyles'] = S;
  mods['@/lib/guestTrial'] = { useTranslationTokenGetter: f => f };
  const chip = {};
  new Function('require', 'exports', chipCode)(req, chip);
  const out = {};
  new Function('require', 'exports', 'process', '__DEV__', code)(
    req,
    out, { env: { EXPO_PUBLIC_REVENUECAT_TEST_API_KEY: 'isolated-fixture-key' } }, true,
  );
  document.querySelector('#root').style.display = 'none';
  const el = document.createElement('div');
  el.id = 'credits-review';
  el.style.cssText = 'position:fixed;inset:0;z-index:9999;display:flex;flex-direction:column;background:#FAF6F0';
  document.body.appendChild(el);
  const root = D.createRoot(el);
  function render() {
    root.render(R.createElement(SA.SafeAreaProvider, {
      initialMetrics: { frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } },
    }, R.createElement(RN.View, { style: { flex: 1, backgroundColor: S.C.paper } },
      R.createElement(RN.Text, { style: { padding: 8, fontSize: 11, textAlign: 'center', color: S.C.grey, fontFamily: S.F.regular } },
        'Fixture preview · example balance, prices and history · purchases mocked'),
      R.createElement(RN.View, { testID: 'app-top-bar', style: { paddingHorizontal: 16, paddingVertical: 6, flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 8 } },
        R.createElement(chip.CreditsChip, { key: `chip-${scenario}-${options.balance}`, onOpenCredits: () => {}, onSignIn: () => {}, refreshKey: String(options.balance) }),
        R.createElement(AB.AccountButton, { onPress: () => {} })),
      R.createElement(RN.ScrollView, { style: { flex: 1 }, contentContainerStyle: { paddingBottom: 24 } },
        R.createElement(out.CreditsPanel, { key: scenario })),
      options.shortage ? R.createElement(CS.ConfirmSheet, {
        visible: true, entries: [{ id: 1, media: { name: 'Example family-call.mp4', uri: 'fixture://example', mimeType: 'video/mp4' } }],
        details: { 1: { durationSeconds: 108, sizeBytes: 18300000, error: null } }, metadataLoading: false,
        language: { code: 'hi', name: 'Hindi', native: '\u0939\u093f\u0928\u094d\u0926\u0940', voiceAvailable: true },
        sourceLanguage: 'Detect automatically', sourceCode: 'auto', onPickSource: () => {},
        prepared: [{ previewId: 'fixture', key: 'fixture', quote: { minutes: 2, available: 0, unlimited: false, can_translate: false, multiplier: 1, reason: '' } }],
        checking: false, requoting: false, prepError: null, allPrepared: true,
        onCheck: () => {}, onCancelCheck: () => {}, onRetryQuote: () => {},
        audioMode: 'mute', onAudioModeChange: () => {}, subtitlesOnly: false, addSubtitles: false, onAddSubtitlesChange: () => {},
        availableMinutes: 0, unlimited: false, balanceLoading: false, balanceError: null, signedIn: true,
        onClose: () => {}, onDismiss: () => {}, onPickLanguage: () => {}, onConfirm: () => { throw Error('Translate must not be reachable'); },
        onOpenCredits: () => { window.__creditsReview.openedMinutes = true; }, onRetryBalance: () => {}, onChangeSelection: () => {},
      }) : null,
      R.createElement(T.AppTabBar, { active: 'Credits', onChange: () => {} }))));
  }
  window.__creditsReview = {
    checks,
    reset: changes => {
      if (pending) throw Error('Finish or cancel the fixture purchase before resetting');
      options = { user: 'fixture-a', balance: 5, reserved: 0, noPrices: false, failBalance: false, history: 'rows', ...changes };
      checks.purchases.length = 0;
      scenario++;
      render();
    },
    switchUser: () => { options = { ...options, user: 'fixture-b', balance: 9, reserved: 0 }; render(); },
    finishPurchase: (outcome = 'success') => {
      if (!pending) throw Error('No fixture purchase pending');
      const job = pending;
      pending = null;
      if (outcome === 'cancel') job.reject({ userCancelled: true });
      else if (outcome === 'error') job.reject(Error('Example purchase failed. Please try again.'));
      else {
        options.balance += Number(job.id.split('_').at(-1));
        job.resolve({});
      }
    },
  };
  render();
  console.log('Isolated Credits fixture mounted. No real accounts, purchases or credits modified.');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(await buildCreditsFixture());