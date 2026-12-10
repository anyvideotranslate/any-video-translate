import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';

const ts = createRequire(import.meta.url)('typescript');
const source = await readFile(new URL('../components/TranslationQueueItem.tsx', import.meta.url), 'utf8');
const code = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
const jsx = (type, props) => ({ type, props });
const unexpected = () => { throw new Error('Presentation check must not send requests'); };
const dependencies = {
  'react': {
    useEffect: () => {},
    useRef: (current) => ({ current }),
    useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
  },
  'react/jsx-runtime': { jsx, jsxs: jsx },
  'react-native': { Modal: 'Modal', Pressable: 'Pressable', Text: 'Text', View: 'View' },
  'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 24, bottom: 24 }) },
  'react-native-svg': { default: 'Svg', Path: 'Path' },
  '@clerk/expo': { useAuth: () => ({ getToken: unexpected, userId: null, isLoaded: true }) },
  '@/components/TranslationFailurePanel': { TranslationFailurePanel: 'TranslationFailurePanel' },
  '@/lib/translationFailure': { failureMessage: () => '', supportReference: () => null },
  '@/lib/libraryCharge': { chargeLine: () => '', failureLabel: () => '' },
  '@/lib/credits': { notifyMinutesChanged: unexpected },
  '@/lib/trialLimit': { isTrialLimitMessage: () => false },
  '@/constants/translationStyles': { C: {}, F: {} },
  '@/components/TranslationPanels': {
    PrimaryButton: 'PrimaryButton', ProgressPanel: 'ProgressPanel',
    ResultPanel: 'ResultPanel', StoppingPanel: 'StoppingPanel', progressStage: () => 'Translating',
  },
  '@/hooks/useTranslationJob': {
    useTranslationJob: () => ({
      screen: { step: 'uploading' }, message: null, uploadFraction: 0.5,
      beginTranslation: unexpected, resumeTranslation: unexpected, cancelTranslation: unexpected,
    }),
  },
  '@/languages': { LANGUAGES: [{ code: 'ta-IN', name: 'Tamil' }], AFRICAN_LANGUAGES: [] },
  '@/lib/translation': { apiBase: () => '/api/translation' },
  '@/lib/downloadTranslation': { downloadTranslation: unexpected },
  '@/lib/translationExport': { shareTranslatedFile: unexpected },
  '@/lib/guestTrial': { useTranslationTokenGetter: (f) => f },
  '@/lib/useRatingFeedback': { useRatingFeedback: () => ({}) },
  '@/lib/auth': { useStableTokenGetter: (getToken) => getToken },
  '@/components/library/LibraryQueueCard': { LibraryQueueCard: 'LibraryQueueCard' },
  '@/lib/library': {
    libraryStatusFor: () => 'in-progress', matchesLibraryFilter: () => true,
    readyTimeLabel: () => 'Ready',
  },
};
const exports = {};
runInNewContext(code, {
  exports, Date, setTimeout, clearTimeout, setInterval, clearInterval,
  require: (name) => {
    if (!(name in dependencies)) throw new Error(`Unexpected dependency: ${name}`);
    return dependencies[name];
  },
});
const props = {
  entry: { id: 1, media: { uri: 'fixture.wav', name: 'fixture.wav', mimeType: 'audio/wav' }, languageCode: 'ta-IN', audioMode: 'mute' },
  ownerKey: 'guest', libraryFilter: 'all', onLibraryStatus: () => {},
  onRemove: () => {}, onAccepted: () => {}, onFocus: () => {}, onBack: () => {}, onTranslateAnother: () => {},
};
function nodes(tree) {
  if (!tree || typeof tree !== 'object') return [];
  const children = tree.props?.children;
  return [tree, ...(Array.isArray(children) ? children : [children]).flatMap(nodes)];
}
for (const showInLibrary of [true, false]) {
  const tree = exports.TranslationQueueItem({ ...props, showInLibrary, focused: true });
  const rendered = nodes(tree);
  assert.equal(rendered.filter((n) => n.type === 'Modal').length, 1, 'Focused progress must remain visible on every tab');
  assert.equal(rendered.filter((n) => n.type === 'LibraryQueueCard').length, showInLibrary ? 1 : 0);
  assert.equal(rendered.some((n) => n.props?.style?.display === 'none'), false, 'A native modal must not have a hidden presentation ancestor');
}
const closed = nodes(exports.TranslationQueueItem({ ...props, showInLibrary: false, focused: false }));
assert.equal(closed.some((n) => n.type === 'Modal'), false);
const home = await readFile(new URL('../app/index.tsx', import.meta.url), 'utf8');
const queueStyle = home.match(/<View style=\{\{([^\n]*?)\}\} testID="translation-queue">/);
assert.ok(queueStyle);
assert.equal(/\bdisplay\s*:/.test(queueStyle[1]), false, 'Queue controller container must not use display:none');
console.log('Progress modal remains outside hidden Library cards; closing removes only its presentation. No requests were sent.');