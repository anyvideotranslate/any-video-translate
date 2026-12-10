import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const ts = createRequire(import.meta.url)('typescript');
const source = readFileSync(new URL('../components/SaveToast.tsx', import.meta.url), 'utf8');

function harness() {
  let effect, cleanup, sequence, completion;
  const states = [], values = [];
  const opacity = { setValue: value => values.push(value) };
  const animation = { start: cb => { completion = cb; }, stop: () => { animation.stopped = true; } };
  const mocks = {
    react: {
      useRef: () => ({ current: opacity }),
      useState: () => [true, value => states.push(value)],
      useEffect: callback => { effect = callback; },
    },
    'react-native': { Text: 'Text', Animated: {
      Value: function () { return opacity; },
      delay: duration => ({ delay: duration }),
      timing: (value, config) => ({ value, ...config }),
      sequence: steps => { sequence = steps; return animation; },
    } },
    '@/constants/translationStyles': { C: {}, F: {} },
    'react/jsx-runtime': { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) },
  };
  const module = { exports: {} };
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  new Function('require', 'module', 'exports', compiled)(name => {
    assert.ok(name in mocks, `Unexpected dependency: ${name}`);
    return mocks[name];
  }, module, module.exports);
  return {
    render(notice) { const tree = module.exports.SaveToast({ notice }); cleanup?.(); cleanup = effect(); return tree; },
    states, values, animation,
    get sequence() { return sequence; },
    finish(finished) { completion({ finished }); },
    unmount() { cleanup?.(); },
  };
}

test('confirmed saves show a bottom toast for two seconds including fade', () => {
  const h = harness();
  const tree = h.render({ text: 'Saved to Gallery', error: false });
  assert.equal(tree.props.children.props.children, '✓ Saved to Gallery');
  assert.equal(tree.props.style.position, 'absolute');
  assert.equal(tree.props.style.bottom, 20);
  assert.deepEqual(h.values, [1]);
  assert.equal(h.sequence[0].delay + h.sequence[1].duration, 2000);
  assert.equal(h.sequence[1].toValue, 0);
  h.finish(true);
  assert.deepEqual(h.states, [true, false]);
});

test('repeated saves restart the timer and unmount stops animation', () => {
  const h = harness();
  h.render({ text: 'Saved to Downloads', error: false });
  h.render({ text: 'Saved to Downloads', error: false });
  assert.deepEqual(h.values, [1, 1]);
  assert.equal(h.animation.stopped, true);
  h.finish(false);
  assert.deepEqual(h.states, [true, true], 'cancelled animation must not hide a newer toast');
  h.unmount();
});

test('failures and empty notices never show a success toast', () => {
  const h = harness();
  assert.equal(h.render({ text: 'Save failed', error: true }), null);
  assert.equal(h.render(null), null);
  assert.deepEqual(h.states, [false, false]);
  assert.equal(h.sequence, undefined);
});

test('subtitle export stays secondary and all successful exports use shared notice', () => {
  const panel = readFileSync(new URL('../components/TranslationPanels.tsx', import.meta.url), 'utf8');
  const layout = readFileSync(new URL('../components/TranslationResultLayout.tsx', import.meta.url), 'utf8');
  assert.ok(panel.includes('Video with subtitles (MP4)'));
  assert.ok(panel.includes("label: 'Text (.txt)'"));
  assert.ok(!panel.includes("label: 'Subtitle file (.srt)'"));
  assert.ok(!panel.includes('setCaptionNotice'));
  assert.equal((panel.match(/setDownloadNotice\(\{ text, error: false \}\)/g) || []).length, 2);
  assert.ok(layout.includes('{notice?.error && ('));
  assert.ok(layout.includes('<SaveToast notice={notice} />'));
});
