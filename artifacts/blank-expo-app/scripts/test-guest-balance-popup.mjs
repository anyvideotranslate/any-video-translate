import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
const ts = createRequire(import.meta.url)('typescript');
async function load(path, deps = {}) {
  const code = ts.transpileModule(await readFile(new URL(path, import.meta.url), 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const exports = {};
  new Function('require', 'exports', code)(name => {
    if (!(name in deps)) throw new Error(`Unstubbed ${name}`);
    return deps[name];
  }, exports);
  return exports;
}
const billing = await load('../lib/billing-format.ts');
const jsx = (type, props) => ({ type, props });
const { NoMinutesPopup } = await load('../components/NoMinutesPopup.tsx', {
  react: { useEffect() {}, useState: init => [init, () => {}], useRef: value => ({ current: value }) },
  'react/jsx-runtime': { jsx, jsxs: jsx },
  'react-native': {
    AccessibilityInfo: {}, Modal: 'Modal', Pressable: 'Pressable', Text: 'Text', View: 'View',
    Animated: { View: 'Animated.View', Value: class { interpolate() { return 0; } } },
    Easing: {}, StyleSheet: { create: x => x },
  },
  '@expo/vector-icons': { Feather: 'Feather' },
  '@/constants/translationStyles': { C: {}, F: {} }, '@/lib/billing-format': billing,
});
const nodes = tree => !tree || typeof tree !== 'object' ? [] : [
  tree, ...[tree.props?.children].flat(Infinity).flatMap(nodes),
];
const text = tree => typeof tree === 'string' ? tree :
  !tree || typeof tree !== 'object' ? '' : [tree.props?.children].flat(Infinity).map(text).join('');
test('shows the actual min:sec balance and only approved copy; sign-in and both close actions work', () => {
  let signIns = 0, closes = 0;
  const tree = NoMinutesPopup({ visible: true, remainingSeconds: 247,
    onSignIn: () => signIns++, onClose: () => closes++ });
  const all = nodes(tree);
  assert.equal(text(tree), '4:07free minutes left. Top up to continue.Sign in or sign up');
  all.find(n => n.props?.testID === 'no-minutes-sign-in').props.onPress();
  all.find(n => n.props?.testID === 'no-minutes-close').props.onPress();
  tree.props.onRequestClose();
  assert.equal(signIns, 1); assert.equal(closes, 2);
});
test('zero is a real displayed balance; unknown, invalid and hidden balances never invent minutes', () => {
  const props = { visible: true, onSignIn() {}, onClose() {} };
  assert.ok(text(NoMinutesPopup({ ...props, remainingSeconds: 0 })).startsWith('0:00'));
  for (const remainingSeconds of [null, -1, 2.5, NaN]) {
    assert.equal(NoMinutesPopup({ ...props, remainingSeconds }), null);
  }
  assert.equal(NoMinutesPopup({ ...props, visible: false, remainingSeconds: 247 }), null);
});
