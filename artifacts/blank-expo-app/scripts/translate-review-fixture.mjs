// Isolated browser fixture of the real TranslateHome, ConfirmSheet and TranslationResultLayout
// components, injected into the Expo web page. Clerk, credits, preparation and jobs are stubbed:
// no auth bypass, no network, no uploads, no charges. Expo web viewport only, NOT Android native.
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const files = {
  home: '../components/TranslateHome.tsx',
  sheet: '../components/ConfirmSheet.tsx',
  result: '../components/TranslationResultLayout.tsx',
  staged: '../components/StagedMediaCard.tsx',
  intake: '../lib/intake.ts',
  progress: '../components/TranslationProgressPanel.tsx',
  transcript: '../lib/transcript.ts',
};
export async function buildTranslateFixture() {
  const ts = createRequire(import.meta.url)('typescript');
  const code = {};
  for (const [k, f] of Object.entries(files)) {
    code[k] = ts.transpileModule(await fs.readFile(new URL(f, import.meta.url), 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
    }).outputText;
  }
  return `(${mount.toString()})(${JSON.stringify(code)})`;
}

function mount(code) {
  const all = Array.from(__r.getModules().values()).map(m => m.publicModule?.exports).filter(Boolean);
  const R = all.find(e => e.createElement && e.useState);
  const D = all.find(e => e.createRoot);
  const RN = all.find(e => e.View && e.Pressable && e.StyleSheet);
  const S = all.find(e => e.C?.paper && e.F?.display);
  const SA = all.find(e => e.SafeAreaProvider);
  const SVG = all.find(e => e.Path && e.Circle && e.default);
  const JSX = all.find(e => e.jsx && e.jsxs);
  const BC = all.find(e => e.BrandLogo);
  const LG = all.find(e => Array.isArray(e.LANGUAGES) && Array.isArray(e.AFRICAN_LANGUAGES));
  const TR = all.find(e => typeof e.mediaTypeFrom === 'function' && e.MAX_FILE_MB);
  for (const [n, v] of Object.entries({ R, D, RN, S, SA, SVG, JSX, BC, LG, TR })) if (!v) throw Error(`Missing fixture dependency: ${n}`);
  const h = R.createElement;
  const out = {};
  const base = {
    'expo-clipboard': {setStringAsync:async text=>{log.copiedText=text;return true;}},
    '@/lib/trialLimit': all.find(e => e.isTrialLimitMessage),
    '@/lib/ratePrefix': all.find(e => e.ratePrefix),
    '@workspace/api-client-react/translation-progress': all.find(e => e.stageSteps && e.stageSeconds),
    'expo-linear-gradient': all.find(e => e.LinearGradient && !e.Path),
    '@/components/AccountButton': all.find(e => e.AccountButton),
    '@/components/TranslateOptions': all.find(e => e.TranslateOptions),
    react: R, 'react/jsx-runtime': JSX, 'react-native': RN, 'react-native-svg': SVG,
    'react-native-safe-area-context': SA, '@/constants/translationStyles': S, '@/components/BrandChrome': BC,
    '@/languages': LG, '@/lib/translation': TR,
    '@/components/CreditsChip': { CreditsChip: () => h(RN.View, { testID: 'credits-chip-stub', style: { minHeight: 36, paddingHorizontal: 12, borderRadius: 18, backgroundColor: S.C.mist, justifyContent: 'center' } }, h(RN.Text, { style: { fontFamily: S.F.bold, color: S.C.ink } }, '30 min')) },
    '@/hooks/useWelcomeMinutes': { useWelcomeMinutes: () => ({ loading: false, minutes: 5 }) },
  };
  const load = (key) => {
    const exp = {};
    new Function('require', 'exports', 'process', '__DEV__', code[key])((n) => {
      if (n in base) return base[n];
      throw Error(`Unexpected fixture dependency: ${n}`);
    }, exp, { env: {} }, true);
    return exp;
  };
  base['@/components/StagedMediaCard'] = load('staged');
  base['@/lib/transcript'] = load('transcript');
  const intake = load('intake');
  out.Home = load('home').TranslateHome;
  out.Sheet = load('sheet').ConfirmSheet;
  out.Result = load('result').TranslationResultLayout;
  out.Progress = load('progress').TranslationProgressPanel;

  const lang = LG.LANGUAGES.find(l => l.code === 'es') ?? LG.LANGUAGES[0];
  const quote = { minutes: 1, translation_minutes: 1, subtitle_minutes: 0, subtitles_only: false, reason: null, unlimited: false, can_translate: true, detected_language: 'English' };
  const log = { checks: 0, starts: 0, removed: 0 };
  let set = () => {};
  let nextId = 1;
  function Harness() {
    const [st, setSt] = R.useState({ step: 'home', entries: [], sheet: false, checking: false, prepared: null, message: null });
    set = setSt;
    const s = st;
    const check = () => { log.checks++; setSt(p => ({ ...p, sheet: true, checking: true })); setTimeout(() => setSt(p => ({ ...p, checking: false, prepared: { previewId: 'fixture-preview', quote, key: 'k' } })), 300); };
    const reset = () => { log.removed += s.entries.length; setSt(p => ({ ...p, sheet: false, entries: [], prepared: null, message: null })); };
    if (s.step === 'progress') return h(out.Progress, {
      media: {name:'clip.mp4'}, language: lang, percent: 10, stage: 'Recording the new voice',
      currentStage:'dubbing', onCancel:()=>{}, onBack:()=>{}, onTranslateAnother:()=>{},
      status: {stage:'dubbing',source_duration_sec:175,completed_duration_sec:0,
        progress_details:{translated_lines:61,total_lines:61,voices_ready:17},
        stage_timings:{extracting:0.1,transcribing:0.9,translating:4.2}},
    });
    if (s.step === 'player') {
      return h(out.Result, {
        mediaName: s.entries[0]?.media.name ?? 'holiday-clip.mp4', languageName: lang.name, saving: false, sharing: false, notice: null,
        onBack: () => setSt(p => ({ ...p, step: 'home', entries: [], prepared: null })), onSave: () => {}, onShare: () => {},
        expiresAt: Date.now() / 1000 + 23 * 3600, onDelete: () => {},
        feedback: { saved: null, pending: false, submitCount: 0, submit: () => {}, error: null },
        onTranslateAnother: () => setSt(p => ({ ...p, step: 'home', entries: [], prepared: null })),
        transcript: [{ start: 0, text: 'Hola a todos, bienvenidos.' }, { start: 4, text: 'Hoy visitamos el mercado.' }, { start: 9, text: 'Mirad estas naranjas.' }],
        video: h(RN.View, { testID: 'fixture-video', style: { flex: 1, alignItems: 'center', justifyContent: 'center' } }, h(RN.Text, { style: { color: S.C.paper, fontFamily: S.F.medium } }, 'Video player (fixture)')),
      });
    }
    return h(RN.View, { style: { flex: 1 } },
      h(out.Home, {
        language: lang, onPickLanguage: () => {}, onPickMedia: () => window.__translateReview.pick(1), picking: false, pickDisabled: false,
        hasStaged: s.entries.length > 0, stagedEntries: s.entries, onRemoveStaged: () => reset(),
        costReady: !!s.prepared && !s.checking && !s.insufficient, onChangeSelection: reset,
        needsTopUp: !!s.insufficient, priceLine: s.prepared ? (s.priceLine ?? 'This video costs 2:56 · You have 0:00') : null,
        missingMinutesLabel: s.missingMinutesLabel ?? '2:56',
        onTopUp: () => { log.topups = (log.topups || 0) + 1; },
        // Mirrors app/index.tsx: once cost is ready, home Translate starts directly (no second sheet).
        onStart: () => s.prepared ? (log.starts++, setSt(p => ({ ...p, sheet: false, step: 'player' }))) : check(),
        onOpenCredits: () => {}, onSignIn: () => {}, creditsRefreshKey: 'fixture',
      }),
      s.message && h(RN.Text, { testID: 'fixture-message', style: { paddingHorizontal: 20, color: S.C.alert, fontFamily: S.F.regular, fontSize: 14 } }, s.message),
      h(out.Sheet, {
        visible: s.sheet && s.entries.length > 0, entries: s.entries,
        details: Object.fromEntries(s.entries.map(e => [e.id, { durationSeconds: 50, sizeBytes: 8.4 * 1048576, error: null }])),
        metadataLoading: false, language: lang, sourceCode: 'auto', sourceLanguage: 'Detect automatically',
        prepared: s.entries.map(() => s.prepared ?? undefined), checking: s.checking, requoting: false, prepError: null, allPrepared: !!s.prepared,
        onCheck: check, onCancelCheck: () => setSt(p => ({ ...p, checking: false })), onRetryQuote: check,
        audioMode: 'mute', onAudioModeChange: () => {}, subtitlesOnly: false, addSubtitles: false, onAddSubtitlesChange: () => {},
        availableMinutes: 30, unlimited: false, balanceLoading: false, balanceError: null, signedIn: true,
        onClose: () => setSt(p => ({ ...p, sheet: false })), onDismiss: () => {}, onPickLanguage: () => {}, onPickSource: () => {},
        onConfirm: () => { log.starts++; setSt(p => ({ ...p, sheet: false, step: 'player' })); },
        onOpenCredits: () => {}, onRetryBalance: () => {}, onChangeSelection: reset,
      }));
  }
  document.querySelector('#root').style.display = 'none';
  document.querySelector('#translate-review')?.remove();
  const el = document.createElement('div');
  el.id = 'translate-review';
  el.style.cssText = 'position:fixed;inset:0;z-index:9999;display:flex;flex-direction:column;background:#FAF6F0;overflow:auto';
  document.body.appendChild(el);
  const root = D.createRoot(el);
  root.render(h(SA.SafeAreaProvider, { initialMetrics: { frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } } },
    h(RN.View, { style: { flex: 1, backgroundColor: S.C.paper } },
      h(RN.Text, { style: { padding: 6, fontSize: 11, textAlign: 'center', color: S.C.grey, fontFamily: S.F.regular } }, 'Expo web fixture · not Android native · stubbed APIs'),
      h(Harness))));
  window.__translateReview = {
    log,
    state: (patch) => set(p => ({ ...p, ...patch })),
    // Simulate the picker/share returning n files; the real intake policy decides what is kept.
    pick: (n = 1) => {
      const files = Array.from({ length: n }, (_, i) => ({ uri: `fixture://${i}`, name: i ? `second-${i}.mp4` : 'holiday-clip.mp4', mimeType: 'video/mp4', sizeBytes: 8.4 * 1048576 }));
      const r = intake.intakeFirst(files);
      set(p => ({ ...p, prepared: null, message: r.notice, entries: r.items.map(media => ({ id: nextId++, media, languageCode: lang.code, sourceLanguage: 'auto', audioMode: 'mute', addSubtitles: false, ready: false })) }));
    },
    finish: () => set(p => ({ ...p, sheet: false, step: 'player' })),
  };
  console.log('Isolated Translate fixture mounted. No auth, uploads, jobs or credits touched.');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(await buildTranslateFixture());
