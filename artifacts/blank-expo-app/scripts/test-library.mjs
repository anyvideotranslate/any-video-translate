import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';

const ts = createRequire(import.meta.url)('typescript');
const source = await readFile(new URL('../lib/library.ts', import.meta.url), 'utf8');
const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
const exports = {};
runInNewContext(code, { exports });
const { libraryStatusFor, matchesLibraryFilter, readyTimeLabel } = exports;
for (const step of ['uploading', 'progress', 'stopping', 'home']) {
  assert.equal(libraryStatusFor(step, false, false), 'in-progress');
}
assert.equal(libraryStatusFor('result', false, false), 'ready');
assert.equal(libraryStatusFor('home', true, false), 'other');
assert.equal(libraryStatusFor('stopping', true, false), 'other');
assert.equal(libraryStatusFor('home', false, true), 'other');
for (const status of ['ready', 'in-progress', 'other']) assert.equal(matchesLibraryFilter('all', status), true);
assert.equal(matchesLibraryFilter('ready', 'ready'), true);
assert.equal(matchesLibraryFilter('ready', 'in-progress'), false);
assert.equal(matchesLibraryFilter('in-progress', 'in-progress'), true);
assert.equal(matchesLibraryFilter('in-progress', 'other'), false);
const now = 1_800_000;
assert.equal(readyTimeLabel((now + 23.5 * 3600_000) / 1000, now), 'Ready · Deleted in 23 h');
assert.equal(readyTimeLabel((now + 24 * 3600_000) / 1000, now), 'Ready · Deleted in 24 h');
assert.equal(readyTimeLabel((now + 30 * 60_000) / 1000, now), 'Ready · Deleted in 30 min');
assert.equal(readyTimeLabel((now + 30_000) / 1000, now), 'Ready · Deleted in 1 min');
assert.equal(readyTimeLabel(now / 1000, now), 'Ready · being deleted now');
for (const missing of [null, undefined, NaN]) assert.equal(readyTimeLabel(missing, now), 'Ready to watch');
console.log('Library classification, all filters, staged/failure states and server-expiry countdown checks passed.');