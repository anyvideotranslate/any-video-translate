import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';

const ts = createRequire(import.meta.url)('typescript');
const source = await readFile(new URL('../components/CreditsLayout.tsx', import.meta.url), 'utf8');
const jsx = (type, props) => ({ type, props });
const dependencies = {
  'react/jsx-runtime': { jsx, jsxs: jsx },
  'react-native': Object.fromEntries(
    ['ActivityIndicator', 'Pressable', 'Text', 'View'].map(name => [name, name])),
  '@/constants/translationStyles': { C: {}, F: {} },
  './TesterCodeForm': { default: 'TesterCodeForm' },
};
const exported = {};
runInNewContext(ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText, {
  exports: exported,
  require(name) {
    assert(name in dependencies, `Unexpected dependency: ${name}`);
    return dependencies[name];
  },
});
function text(node) {
  if (Array.isArray(node)) return node.map(text).join('');
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node !== 'object') return String(node);
  return text(node.props?.children);
}
function render(reserved, signedIn = true) {
  return text(exported.CreditsLayout({
    packs: [], purchasingId: null, signedIn, authLoading: false,
    balanceBusy: false, balance: 900, reserved,
  }));
}
for (const [seconds, label] of [[1, '0:01'], [30, '0:30'], [65, '1:05'], [3600, '60:00']]) {
  test(`reserved ${seconds} seconds renders ${label} minutes, not raw minutes`, () => {
    assert(render(seconds).includes(`${label} minutes reserved for unfinished translations.`));
    assert(!render(seconds).includes(`${seconds} minutes are reserved`));
  });
}
test('zero holds and signed-out balances do not show reserved minutes', () => {
  assert(!render(0).includes('reserved for unfinished translations'));
  assert(!render(65, false).includes('reserved for unfinished translations'));
});
