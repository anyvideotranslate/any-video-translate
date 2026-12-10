import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
const ts = createRequire(import.meta.url)('typescript');
const src = await readFile(new URL('../lib/preparationFlow.ts', import.meta.url), 'utf8');
const m = { exports: {} };
new Function('module', 'exports', ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText)(m, m.exports);
const { prepareAll, orphaned, capacityMessage } = m.exports;

function fake({ failOn, staleAfter } = {}) {
  const s = { created: [], removed: [], n: 0 };
  return { s, svc: {
    create: async (e) => { if (e === failOn) throw new Error('capacity'); const p = { id: `p${++s.n}`, e }; s.created.push(p.id); return p; },
    remove: (p) => s.removed.push(p.id),
    isStale: () => staleAfter !== undefined && s.created.length >= staleAfter,
  } };
}

{ const { s, svc } = fake(); const r = await prepareAll(['a', 'b'], svc);
  assert.equal(r.size, 2); assert.deepEqual(s.removed, [], 'success deletes nothing'); }
{ const { s, svc } = fake({ failOn: 'b' });
  await assert.rejects(prepareAll(['a', 'b'], svc), /capacity/);
  assert.deepEqual(s.removed, ['p1'], 'earlier preview deleted when a later entry fails'); }
{ const { s, svc } = fake({ staleAfter: 1 }); const r = await prepareAll(['a', 'b'], svc);
  assert.equal(r.size, 0, 'stale run commits nothing');
  assert.deepEqual(s.removed, ['p1'], 'stale/cancelled result is deleted'); assert.equal(s.created.length, 1, 'stops creating after stale'); }
{ const { s, svc } = fake({ staleAfter: 2 }); const r = await prepareAll(['a', 'b'], svc);
  assert.equal(r.size, 0); assert.deepEqual(s.removed.sort(), ['p1', 'p2'], 'abandoned run removes every preview it made'); }

const held = { 1: 'x', 2: 'y', 3: 'z' };
assert.deepEqual(orphaned(held, [2]).map(([id]) => id), [1, 3], 'removed entries are deleted');
assert.deepEqual(orphaned({}, [1]), []);
// Accepted (consumed) ids are dropped from `held` before cleanup runs, so they are never listed.
const { 2: _accepted, ...afterConsume } = held;
assert.deepEqual(orphaned(afterConsume, []).map(([id]) => id), [1, 3], 'consumed id 2 is never deleted');

assert.equal(capacityMessage(429, 'Too many held previews.'), 'Too many held previews.');
assert.equal(capacityMessage(409, 'This prepared file has already been submitted.'), 'This prepared file has already been submitted.');
assert.equal(capacityMessage(500, 'Oops'), 'Oops');
console.log('Preparation flow: partial failure, stale results, orphan and capacity checks passed.');
