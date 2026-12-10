// Real Me, Settings and Account presentation with all account APIs isolated.
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

export async function buildMeFixture() {
  const ts = createRequire(import.meta.url)('typescript');
  const source = await fs.readFile(new URL('../components/AccountPanel.tsx', import.meta.url), 'utf8');
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  return `(${mount.toString()})(${JSON.stringify(code)})`;
}

function mount(code) {
  const all = Array.from(__r.getModules().values()).map(m => m.publicModule?.exports).filter(Boolean);
  const R = all.find(e => e.createElement && e.useState);
  const D = all.find(e => e.createRoot);
  const RN = all.find(e => e.View && e.Pressable && e.StyleSheet);
  const S = all.find(e => e.C?.paper && e.F?.display);
  const M = all.find(e => e.MePanel);
  const P = all.find(e => e.SettingsPanel);
  const B = all.find(e => e.BrandHeader);
  const T = all.find(e => e.AppTabBar);
  const SA = all.find(e => e.SafeAreaProvider);
  const JSX = all.find(e => e.jsx && e.jsxs);
  for (const [name, value] of Object.entries({ R, D, RN, S, M, P, B, T, SA, JSX })) {
    if (!value) throw Error(`Missing fixture dependency ${name}`);
  }
  const versionNode = Array.from(document.querySelectorAll('#root div'))
    .find(node => node.children.length === 0 && node.textContent.trim().startsWith('Version '));
  const version = versionNode?.textContent.trim().slice('Version '.length);
  const checks = { navigate: [], accountActions: [], signIn: 0, signOut: 0, language: 0, audio: [], mutations: 0 };
  const blockedMutation = async () => { checks.mutations++; throw Error('Account mutations are blocked in this layout review.'); };
  const getToken = async () => 'isolated-fixture-token';
  let accountStatus = 'active';
  const user = {
    id: 'fixture-account', firstName: 'Example', lastName: 'Account', passwordEnabled: true,
    primaryEmailAddress: { id: 'fixture-email', emailAddress: 'example@example.invalid', verification: { status: 'verified' } },
    updatePassword: blockedMutation, createEmailAddress: blockedMutation, update: blockedMutation,
  };
  const mods = {
    react: R, 'react/jsx-runtime': JSX, 'react-native': RN,
    '@clerk/expo': {
      useAuth: () => ({ isLoaded: true, isSignedIn: true, userId: user.id, getToken }),
      useUser: () => ({ isLoaded: true, user }),
      useSession: () => ({ session: {} }),
      useReverification: fn => fn,
    },
    '@/components/BrandChrome': B, '@/constants/translationStyles': S,
    '@/lib/auth': { useStableTokenGetter: f => f },
    '@/lib/account': {
      getAccount: async () => ({ userId: user.id, status: accountStatus }),
      updateAccountName: blockedMutation, deleteAccount: blockedMutation,
    },
  };
  const out = {};
  new Function('require', 'exports', code)(name => {
    if (!mods[name]) throw Error(`Unexpected fixture dependency: ${name}`);
    return mods[name];
  }, out);
  document.querySelector('#root').style.display = 'none';
  const el = document.createElement('div');
  el.id = 'me-review';
  el.style.cssText = 'position:fixed;inset:0;z-index:9999;display:flex;flex-direction:column;background:#FAF6F0';
  document.body.appendChild(el);
  const root = D.createRoot(el);
  let props = {
    signedIn: true, displayName: 'Example account', accountEmail: 'example@example.invalid',
    passwordEnabled: true, version,
  };
  let prefs = { languageName: 'English (India)', audioMode: 'overlay', preferencesReady: true };
  let page = 'Me';
  let section;
  const back = () => { page = 'Me'; render(); };
  const render = () => {
    user.passwordEnabled = props.passwordEnabled ?? false;
    let content;
    if (page === 'Settings') {
      content = R.createElement(P.SettingsPanel, {
        ...prefs, onPickLanguage: () => checks.language++,
        onAudioModeChange: mode => { checks.audio.push(mode); prefs.audioMode = mode; render(); },
      });
    } else if (page === 'Account' && props.signedIn) {
      content = R.createElement(out.AccountPanel, {
        section, onBack: back, onSignOut: () => checks.signOut++, onDeleted: blockedMutation,
      });
    } else {
      content = R.createElement(M.MePanel, {
        ...props, onSignIn: () => checks.signIn++, onSignOut: () => checks.signOut++,
        onNavigate: target => { checks.navigate.push(target); if (target === 'Settings') page = target; render(); },
        onAccountAction: target => { checks.accountActions.push(target); page = 'Account'; section = target; render(); },
      });
    }
    root.render(R.createElement(SA.SafeAreaProvider, {
      initialMetrics: { frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } },
    }, R.createElement(RN.View, { style: { flex: 1, backgroundColor: S.C.paper } },
      R.createElement(RN.Text, { style: { padding: 8, fontSize: 11, textAlign: 'center', color: S.C.grey, fontFamily: S.F.regular } },
        'Signed-in layout example · account APIs isolated'),
      content,
      R.createElement(T.AppTabBar, {
        active: page === 'Settings' ? 'Settings' : 'Me',
        onChange: target => { page = target === 'Settings' ? 'Settings' : 'Me'; render(); },
      }))));
  };
  window.__meReview = {
    checks, back,
    set: changes => { props = { ...props, ...changes }; if (!props.signedIn) page = 'Me'; render(); },
    preferences: changes => { prefs = { ...prefs, ...changes }; render(); },
    accountStatus: status => { accountStatus = status; },
  };
  render();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(await buildMeFixture());