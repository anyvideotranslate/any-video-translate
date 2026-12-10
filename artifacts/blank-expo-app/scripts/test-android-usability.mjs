import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';

const ts = createRequire(import.meta.url)('typescript');
const backSource = await readFile(new URL('../lib/androidBack.ts', import.meta.url), 'utf8');
const exported = {};
runInNewContext(ts.transpileModule(backSource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
}).outputText, { exports: exported });
const back = exported.androidBackTarget;
const home = { keyboardVisible: false, infoPage: 'Home', tab: 'Translate' };
assert.equal(back(home), 'exit');
for (const tab of ['Me', 'Credits', 'Settings', 'Library']) {
  assert.equal(back({ ...home, tab }), 'home');
}
assert.equal(back({ ...home, tab: 'Me', infoPage: 'Account' }), 'page');
assert.equal(back({ ...home, tab: 'Me', infoPage: 'Privacy' }), 'page');
assert.equal(back({ ...home, keyboardVisible: true }), 'keyboard');

// The completed-job layout must not construct a native player. Its separately
// bounded child can fail without losing Save/Share or re-submitting a job.
const result = await readFile(new URL('../components/TranslationPanels.tsx', import.meta.url), 'utf8');
const panel = result.slice(result.indexOf('export function ResultPanel('));
assert.equal(panel.includes('useVideoPlayer('), false);
assert.match(panel, /<ErrorBoundary[^>]*FallbackComponent=\{PreviewFallback\}>/);
assert.match(panel, /<ResultPlayback source=\{source\}/);
assert.match(panel, /onSave=.*onExport\('save'\)/);
assert.match(panel, /onShare=.*onExport\('share'\)/);
assert.equal(result.includes('player.replaceAsync'), false, 'Do not call into a disposed shared player');
assert.equal(result.includes('player.pause()'), false);

const keyboard = await readFile(new URL('../components/KeyboardAwareScroll.tsx', import.meta.url), 'utf8');
assert.match(keyboard, /react-native-keyboard-controller/);
assert.match(keyboard, /bottomOffset=\{24\}/);
for (const file of ['AccountPanel', 'AuthDialog']) {
  const code = await readFile(new URL(`../components/${file}.tsx`, import.meta.url), 'utf8');
  assert.match(code, /<KeyboardAwareScrollView/);
  assert.equal(code.includes('<ScrollView'), false);
}
const index = await readFile(new URL('../app/index.tsx', import.meta.url), 'utf8');
assert.match(index, /useFocusEffect/);
assert.match(index, /hardwareBackPress/);
assert.doesNotMatch(index, /AdminPanel|adminVisible|adminAccess|onAdmin/);
for (const directory of ['app','components','lib','hooks']) {
  const { readdir } = await import('node:fs/promises');
  async function check(folder) {
    for (const entry of await readdir(folder,{withFileTypes:true})) {
      const file = new URL(entry.name+(entry.isDirectory()?'/':''),folder);
      if (entry.isDirectory()) await check(file);
      else if (/\.(ts|tsx)$/.test(entry.name)) {
        const source = await readFile(file,'utf8');
        assert.doesNotMatch(source,/admin-api|AdminPanel|\/api\/admin|\/admin\$|isAdmin|onAdmin/);
      }
    }
  }
  await check(new URL(`../${directory}/`,import.meta.url));
}
const language = await readFile(new URL('../components/LanguageSheet.tsx', import.meta.url), 'utf8');
assert.match(language, /KeyboardAvoidingView.*react-native-keyboard-controller/);

// Exercise the actual component function with a native-player constructor
// failure. ResultPanel must still produce its layout and both export handlers.
const jsx = (type, props) => ({ type, props });
let stateCall = 0;
const resultExports = {};
const boundaryType = Symbol('ErrorBoundary');
const layoutType = Symbol('TranslationResultLayout');
const noRequests = () => { throw new Error('This test must not send requests'); };
const dependencies = {
  '@/lib/captions': { activeCue: () => null, captionsVisible: () => false, parseVtt: () => [] },
  '@/lib/captionExport': { exportCaptionFile: noRequests },
  '@/lib/translation': { apiBase: () => '/api/translation' },
  '@/lib/guestTrial': { useTranslationTokenGetter: f => f },
  react: {
    useEffect: () => {},
    useRef: (current) => ({ current }),
    useState: (initial) => [stateCall++ === 0 ? { uri: 'fixture.mp4' } : initial, () => {}],
  },
  'react/jsx-runtime': { jsx, jsxs: jsx },
  expo: { useEvent: () => ({ status: 'idle' }) },
  'expo-video': {
    useVideoPlayer: () => { throw new Error('fixture native player failure'); },
    VideoView: 'VideoView',
  },
  'react-native': { ActivityIndicator: 'Spinner', Platform: { OS: 'android' }, Pressable: 'Pressable', Text: 'Text', View: 'View' },
  'react-native-svg': { default: 'Svg', Path: 'Path' },
  '@/constants/translationStyles': { C: {}, translationStyles: {} },
  '@/lib/translationExport': { saveTranslatedFile: noRequests, shareTranslatedFile: noRequests },
  '@/components/TranslationResultLayout': { TranslationResultLayout: layoutType },
  '@/components/TranslationProgressPanel': { TranslationProgressPanel: 'Progress' },
  '@/components/AudioResultPlayback': { AudioResultPlayback: 'AudioResultPlayback' },
  '@clerk/expo': { useAuth: () => ({ getToken: noRequests, userId: 'fixture' }) },
  '@/lib/auth': { useStableTokenGetter: (getToken) => getToken },
  '@/components/ErrorBoundary': { ErrorBoundary: boundaryType },
};
runInNewContext(ts.transpileModule(result, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText, {
  exports: resultExports,
  require: (name) => {
    if (!(name in dependencies)) throw new Error(`Unexpected dependency: ${name}`);
    return dependencies[name];
  },
});
const renderedResult = resultExports.ResultPanel({
  ownerKey: 'user:fixture', jobId: 'fixture', language: { name: 'Tamil' },
  mediaName: 'fixture.mp4', resultUrl: '/fixture', onBack: () => {},
});
assert.equal(renderedResult.type, layoutType);
assert.equal(typeof renderedResult.props.onSave, 'function');
assert.equal(typeof renderedResult.props.onShare, 'function');
const boundedPlayer = renderedResult.props.video.props.children[0];
assert.equal(boundedPlayer.type, boundaryType);
assert.throws(() => boundedPlayer.props.children.type(boundedPlayer.props.children.props), /fixture native player failure/);
const fallback = boundedPlayer.props.FallbackComponent();
assert.match(fallback.props.children, /translation is ready/);
console.log('Android Back decisions, keyboard coverage and result-preview isolation checks passed. No network requests sent.');