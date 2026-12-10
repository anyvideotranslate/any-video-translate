import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
const ts = createRequire(import.meta.url)('typescript');
test('the bottom bar has exactly Translate, Library, Minutes and Me, with working actions', async () => {
  const source = await readFile(new URL('../components/AppTabBar.tsx', import.meta.url), 'utf8');
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const jsx = (type, props) => ({ type, props });
  const exports = {};
  new Function('require', 'exports', code)(name => ({
    'react/jsx-runtime': { jsx, jsxs: jsx },
    'react-native': { Pressable: 'Pressable', Text: 'Text', View: 'View' },
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ bottom: 0 }) },
    'react-native-svg': { default: 'Svg', Circle: 'Circle', Path: 'Path', Rect: 'Rect' },
    '@/constants/translationStyles': { C: {}, F: {} },
  })[name], exports);
  const selected = [];
  const tree = exports.AppTabBar({ active: 'Library', onChange: value => selected.push(value) });
  const nodes = value => !value || typeof value !== 'object' ? [] :
    [value, ...[value.props?.children].flat(Infinity).flatMap(nodes)];
  const tabs = nodes(tree).filter(n => n.props?.accessibilityRole === 'tab');
  assert.deepEqual(tabs.map(n => n.props.accessibilityLabel), ['Translate', 'Library', 'Minutes', 'Me']);
  tabs.forEach(n => n.props.onPress());
  assert.deepEqual(selected, ['Translate', 'Library', 'Credits', 'Me']);
  assert.equal(tabs[1].props['aria-selected'], true);
});
test('Me retains sign out/build information and the old settings panel is not mounted', async () => {
  const home = await readFile(new URL('../app/index.tsx', import.meta.url), 'utf8');
  const me = await readFile(new URL('../components/MePanel.tsx', import.meta.url), 'utf8');
  assert.ok(!home.includes('SettingsPanel'));
  assert.match(me, /<BuildLabel/);
  assert.match(me, /onSignOut/);
  assert.match(home, /AsyncStorage\.setItem\(LANGUAGE_STORAGE_KEY, entry\.languageCode\)/);
  assert.match(home, /!preferencesReady \|\| !languageAccess\.ready/);
  assert.ok(!home.includes('[...LANGUAGES, ...AFRICAN_LANGUAGES].some(l => l.code === saved[LANGUAGE_STORAGE_KEY])'),
    'Canonical live catalog codes must not be rejected by the older bundled fallback list.');
  assert.match(home, /!languageAccess\.targets\.length/);
});
