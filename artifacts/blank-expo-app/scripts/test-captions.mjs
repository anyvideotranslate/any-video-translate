import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
const ts = createRequire(import.meta.url)('typescript');
async function load(f) {
  const src = await readFile(new URL(`../lib/${f}`, import.meta.url), 'utf8');
  const m = { exports: {} };
  new Function('module', 'exports', ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText)(m, m.exports);
  return m.exports;
}
const { parseVtt, activeCue, captionExportFile, captionsVisible } = await load('captions.ts');
const { selectionKey, isCurrent, preparedFor } = await load('preparationKey.ts');

const cues = parseVtt('\uFEFFWEBVTT\r\n\r\nNOTE x\r\n\r\n1\r\n00:00:01.000 --> 00:00:02.500 align:start\r\n<i>Hello</i>\r\nworld\r\nthird\r\n\r\n00:03.000 --> 00:04.000\r\nBye\r\n\r\n00:05.000 --> 00:04.000\r\nbad\r\n');
assert.equal(cues.length, 2);
assert.deepEqual(cues[0].lines, ['Hello', 'world'], 'two lines max, tags stripped');
assert.equal(cues[1].start, 3);
assert.equal(activeCue(cues, 0.9), null);
assert.equal(activeCue(cues, 1)?.lines[0], 'Hello', 'start inclusive');
assert.equal(activeCue(cues, 2.5), null, 'end exclusive');
assert.equal(activeCue(cues, 3.5)?.lines[0], 'Bye');

assert.equal(captionsVisible({ add_subtitles: true }, null), true, 'default on when subtitles were added');
assert.equal(captionsVisible({ add_subtitles: true }, false), false, 'explicit off wins');
assert.equal(captionsVisible({ subtitles_only: true }, null), true, 'subtitles-only defaults on');
assert.equal(captionsVisible({ subtitles_only: true }, false), false, 'user can switch off');
assert.equal(captionsVisible({ add_subtitles: true }, true), true);
assert.equal(captionsVisible({}, true), false);
assert.equal(captionsVisible(null, null), false);

const mp4 = captionExportFile('My clip.mov', 'abcdef1234567', 'download');
assert.equal(mp4.name, 'My-clip-subtitled-abcdef12.mp4'); assert.equal(mp4.mime, 'video/mp4'); assert.equal(mp4.path, 'download');
const srt = captionExportFile('My clip.mov', 'abcdef1234567', 'subtitles');
const text = captionExportFile('My clip.mov', 'abcdef1234567', 'text');
assert.equal(text.name, 'My-clip-abcdef12.txt');
assert.equal(text.mime, 'text/plain');
assert.equal(text.path, 'text');
assert.equal(srt.name, 'My-clip-abcdef12.srt'); assert.equal(srt.mime, 'application/x-subrip'); assert.equal(srt.path, 'subtitles');

{
  const a = { target: 'fr', source: 'auto', addSubtitles: false, audioMode: 'mute' };
  assert.notEqual(selectionKey(a), selectionKey({ ...a, target: 'es' }));
  assert.notEqual(selectionKey(a), selectionKey({ ...a, addSubtitles: true }));
  assert.notEqual(selectionKey(a), selectionKey({ ...a, source: 'en' }));
  assert.equal(selectionKey(a), selectionKey({ ...a }));
}
const sel = { target: 'fr', source: 'auto', addSubtitles: false, audioMode: 'mute' };
const map = { 1: { key: selectionKey(sel), quote: { minutes: 2, multiplier: 0.5 } } };
assert.equal(preparedFor(map, 1, sel).quote.multiplier, 0.5, 'exact 0.5 multiplier preserved');
assert.equal(preparedFor(map, 2, sel), undefined, 'another entry cannot use it');
assert.equal(preparedFor(map, 1, { ...sel, target: 'es' }), undefined, 'changed selection invalidates');
assert.equal(isCurrent(undefined, sel), false);
console.log('Caption parser, timing, default and export naming tests passed.');
