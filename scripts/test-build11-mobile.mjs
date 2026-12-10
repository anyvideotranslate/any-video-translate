import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stageSteps, pct, sourceDuration, stageSeconds, fmtClock, repairNote } from '../lib/api-client-react/src/translation-progress.ts';
const read = p => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const root = read('artifacts/blank-expo-app/app/index.tsx');
const panel = read('artifacts/blank-expo-app/components/TranslationProgressPanel.tsx');
const snapshot = { stage: 'dubbing', duration_sec: 120, source_duration_sec: 140, completed_duration_sec: 35,
  created_at: 100, progress_details: { total_lines: 18, translated_lines: 4, voices_ready: 0, placed_lines: 1 } };
test('web and native use the same presentation functions and existing status', () => {
  assert.match(panel, /@workspace\/api-client-react\/translation-progress/);
  assert.match(read('artifacts/avt-website/src/lib/jobs.ts'), /export \{.*stageSteps.*translation-progress/);
  assert.match(read('artifacts/blank-expo-app/components/TranslationQueueItem.tsx'), /status=\{progress\?\.status\}/);
  assert.doesNotMatch(panel, /\bfetch\(|useQuery\(/);
});
test('real counts preserve zero voices and concurrent translating work', () => {
  const steps = stageSteps(snapshot);
  assert.deepEqual(steps.find(s => s.key === 'translating'), { key: 'translating', label: 'Translating lines', done: 4, total: 18, state: 'active' });
  assert.equal(steps.find(s => s.key === 'dubbing').done, 0);
  assert.equal(steps.find(s => s.key === 'muxing').state, 'active');
  assert.equal(pct(snapshot), 25);
  assert.equal(sourceDuration(snapshot), 140);
});
test('missing counts are not fabricated; legacy server counters still work', () => {
  const steps = stageSteps({ stage: 'queued' });
  assert.equal(steps.find(s => s.key === 'translating').done, null);
  assert.equal(pct({ stage: 'transcribing' }), 0);
  assert.equal(stageSteps({ stage: 'translating', total_chunks: 18, translated_chunks: 4 })[2].done, 4);
});
test('subtitles-only omits voices; timing and partial results follow web semantics', () => {
  assert(!stageSteps({ ...snapshot, subtitles_only: true }).some(s => s.key === 'dubbing'));
  assert.equal(pct({ ...snapshot, stage: 'done' }), 100);
  assert.equal(pct({ ...snapshot, stage: 'done', partial: true }), 25);
  assert.equal(stageSeconds({ stage: 'dubbing', performance: { phases: { voice_generation: { elapsed_seconds: 12 } } } }, 'dubbing'), 12);
  assert.equal(fmtClock(3671), '1:01:11');
  assert.equal(repairNote({ stage: 'dubbing', progress_details: { repair_lines: 2 } }), 'Rechecking 2 lines');
});
test('both transfer paths are silent and still refresh balances', () => {
  assert.equal((root.match(/await transferGuestAccount\(getToken\)/g) ?? []).length, 2);
  assert.doesNotMatch(root, /Account updated|setMessage\(moved\.message\)/);
  assert.match(root, /await transferGuestAccount\(getToken\);[\s\S]*?notifyMinutesChanged\(\)/);
});
test('top safe area and Translate header are outside the scrolling content', () => {
  assert.match(root, /testID="app-safe-area" style=\{\[styles.screen, \{ paddingTop: topPad \}\]\}/);
  assert(root.indexOf('<TranslateHomeHeader') < root.indexOf('<ScrollView style={{ flex: 1, display: onHome'));
  assert.doesNotMatch(root, /paddingTop: tab === 'Translate' \? topPad/);
});
test('upload is first, uses website colors, and redundant option labels are absent', () => {
  const home = read('artifacts/blank-expo-app/components/TranslateHome.tsx');
  assert(home.indexOf('testID="choose-media"') < home.indexOf('testID="source-language-picker"'));
  assert.match(home, /#24173A/); assert.match(home, /#3D2763/);
  assert.doesNotMatch(read('artifacts/blank-expo-app/components/TranslateOptions.tsx'), /New voices|Keep original voices/);
});
test('picker search stays outside the keyboard-adjusted scrolling results', () => {
  const sheet = read('artifacts/blank-expo-app/components/LanguageSheet.tsx');
  assert.match(sheet, /presentationStyle="fullScreen"/);
  assert.match(sheet, /autoFocus=\{false\}/);
  assert(sheet.indexOf('testID="language-search"') < sheet.indexOf('<KeyboardAvoidingView'));
  assert.match(root, /title=\{choosingSource \? 'Spoken language' : 'Translate into'\}/);
});
