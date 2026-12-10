import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const uploadSource = readFileSync(new URL('../hooks/useTranslationJob.ts', import.meta.url), 'utf8');
const uploadSetup = uploadSource.match(/request\.open\('POST',[\s\S]*?request\.timeout = 300_000;/)?.[0];
assert.ok(uploadSetup, 'Exercise the actual browser uploader setup, not a duplicate implementation.');
const setup = new Function('request', 'requestHeaders', 'base', uploadSetup);

for (const headers of [
  { 'X-Guest-Token': 'avtguest.test.signature' },
  { Authorization: 'Bearer signed-account-test' },
]) {
  test(`browser upload preserves ${Object.keys(headers)[0]} without undefined Authorization`, () => {
    const sent = {};
    let opened = '';
    const request = {
      open(method, url) { assert.equal(method, 'POST'); opened = url; },
      setRequestHeader(name, value) { assert.equal(typeof value, 'string'); sent[name] = value; },
    };
    setup(request, headers, '/api/translation');
    assert.equal(opened, '/api/translation/jobs');
    assert.equal(request.timeout, 300_000, 'browser uploads cannot wait indefinitely');
    assert.deepEqual(sent, headers);
  });
}

for (const component of ['TranslationQueueItem', 'TranslationPanels']) {
  const source = readFileSync(new URL(`../components/${component}.tsx`, import.meta.url), 'utf8');
  test(`${component} gates by loaded guest/account ownership for playback and export`, () => {
    const expression = source.match(/currentOwnerKeyRef\.current = ([^;]+);/)?.[1];
    assert.ok(expression);
    const owner = new Function('userId', 'isLoaded', `return ${expression}`);
    assert.equal(owner(null, false), null, 'Do not open guest files before auth initialization.');
    assert.equal(owner(null, true), 'guest');
    assert.equal(owner('account-test', true), 'user:account-test');
    assert.ok(source.includes('useTranslationTokenGetter'));
    assert.ok(source.includes('ownerKey !== currentOwnerKeyRef.current'));
    assert.ok(!source.includes('currentUserIdRef'));
    assert.ok(!source.includes('Bearer ${token}'), 'Playback must use the shared guest/account header helper.');
  });
}
