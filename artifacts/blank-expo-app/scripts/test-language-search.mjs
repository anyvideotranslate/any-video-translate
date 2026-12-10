import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const { buildSync } = createRequire(new URL('../../api-server/package.json', import.meta.url))('esbuild');
const result = buildSync({ entryPoints: [fileURLToPath(new URL('../lib/languageSearch.ts', import.meta.url))], bundle: true, platform: 'node', format: 'esm', write: false });
const { filterLanguages } = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);
const L = [
  { code: 'ms-MY', name: 'Malay', native: 'Bahasa Melayu' },
  { code: 'ml-IN', name: 'Malayalam', native: 'മലയാളം' },
  { code: 'ta-IN', name: 'Tamil', native: 'தமிழ்' },
  { code: 'yo', name: 'Yoruba', native: 'Yorùbá' },
  { code: 'es-US', name: 'Spanish (Latin America)', native: 'Español' },
  { code: 'en-IN', name: 'English (India)', native: 'English' },
];
const codes = q => filterLanguages(L, q).map(l => l.code);
test('mal matches Malay and Malayalam', () => assert.deepEqual(codes('mal'), ['ms-MY', 'ml-IN']));
test('native script matches', () => assert.deepEqual(codes('தமி'), ['ta-IN']));
test('accent-insensitive native name', () => assert.deepEqual(codes('espanol'), ['es-US']));
test('group region matches membership', () => assert.deepEqual(codes('african'), ['yo']));
test('Indian group and region in name', () => assert.deepEqual(codes('india'), ['ml-IN', 'ta-IN', 'en-IN']));
test('region text in name', () => assert.deepEqual(codes('latin'), ['es-US']));
test('empty query returns all', () => assert.equal(codes('  ').length, L.length));
test('server region is searchable even when absent from name or group', () => {
  assert.equal(filterLanguages([{ code: 'ms', name: 'Malay', native: 'Melayu', region: 'Asia and the Middle East' }], 'middle east').length, 1);
});
