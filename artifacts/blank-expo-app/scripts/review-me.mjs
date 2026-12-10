// Real public preferences navigation and isolated signed-in layout review.
import assert from 'node:assert/strict';
import { reviewBrowser, wait } from './review-browser.mjs';
import { buildMeFixture } from './me-review-fixture.mjs';

const browser = await reviewBrowser('me');
const { cmd, ev, until, size, shot } = browser;
const click = async id => {
  await ev(`(document.querySelector('#me-review') ?? document).querySelector('[data-testid="${id}"]').click()`);
  await wait(150);
};
const back = async () => {
  await ev(`(document.querySelector('#me-review') ?? document).querySelector('[aria-label="Back to previous screen"]').click()`);
  await until(`!!(document.querySelector('#me-review') ?? document).querySelector('[data-testid="me-referral"]')`);
};
try {
  const url = process.env.ME_REVIEW_URL ||
    (process.env.REPLIT_EXPO_DEV_DOMAIN ? `https://${process.env.REPLIT_EXPO_DEV_DOMAIN}` : undefined);
  assert.ok(url, 'Set ME_REVIEW_URL');
  await size(390, 844);
  await cmd('Page.navigate', { url });
  await until(`!!document.querySelector('[data-testid="tab-me"]')`);
  await click('tab-me');
  await until(`!!document.querySelector('[data-testid="me-referral"]')`);
  await shot('me-guest-review');
  assert.equal(await ev(`!!document.querySelector('[data-testid="me-language"]')`), false);
  assert.equal(await ev(`!!document.querySelector('[data-testid="me-settings"]')`), false);
  await click('tab-settings');
  await until(`!!document.querySelector('[data-testid="settings-language"]') && document.querySelector('[data-testid="settings-language"]').getAttribute('aria-disabled') !== 'true'`);
  await shot('me-settings-review');
  assert.equal(await ev(`document.querySelector('[data-testid="settings-language"]').textContent.includes('Default Translation Language')`), true);
  assert.equal(await ev(`document.querySelector('[data-testid="settings-subtitles"]').getAttribute('aria-disabled')`), 'true');
  assert.equal(await ev(`document.querySelector('[data-testid="settings-subtitles"]').getAttribute('aria-checked')`), 'false');
  assert.equal(await ev(`!!document.querySelector('[aria-label="Back to previous screen"]')`), false);
  await size(320, 568); await wait(150);
  const boxes = await ev(`Array.from(document.querySelectorAll('[role="tab"]')).map(e => {
    const r=e.getBoundingClientRect(); return {label:e.getAttribute('aria-label'),left:r.left,right:r.right,width:r.width,height:r.height};
  })`);
  assert.deepEqual(boxes.map(b => b.label), ['Translate', 'Library', 'Credits', 'Settings', 'Me']);
  for (let i = 0; i < boxes.length; i++) {
    assert.ok(boxes[i].width >= 48 && boxes[i].height >= 48 && boxes[i].right <= 320);
    if (i) assert.ok(boxes[i].left >= boxes[i - 1].right - 0.5);
  }
  assert.equal(await ev(`document.querySelector('#root').scrollWidth > 320`), false);
  await shot('settings-main-small-review');
  await size(390, 844); await wait(100);
  for (const name of ['library', 'credits', 'me', 'translate', 'settings']) {
    await click(`tab-${name}`);
    await until(`document.querySelector('[data-testid="tab-${name}"]').getAttribute('aria-selected') === 'true'`);
  }
  await until(`!!document.querySelector('[data-testid="settings-language"]')`);
  await click('audio-mode-mute');
  assert.equal(await ev(`document.querySelector('[data-testid="audio-mode-mute"]').getAttribute('aria-checked')`), 'true');
  await click('audio-mode-overlay');
  assert.equal(await ev(`document.querySelector('[data-testid="audio-mode-overlay"]').getAttribute('aria-checked')`), 'true');
  await click('settings-language');
  await until(`!!document.querySelector('[data-testid="language-hi-IN"]')`);
  await click('language-hi-IN');
  await until(`document.querySelector('[data-testid="settings-language"]')?.textContent.includes('Hindi')`);
  await click('tab-me');
  for (const [id, text] of [['me-help', 'Here to help'], ['me-privacy', 'Your privacy'], ['me-terms', 'Terms of use']]) {
    await click(id);
    await until(`document.body.textContent.includes(${JSON.stringify(text)})`);
    await back();
  }
  await click('tab-translate');
  await until(`document.body.textContent.includes('Hindi')`);
  await click('tab-me');
  await until(`!!document.querySelector('[data-testid="me-referral"]')`);
  await ev(await buildMeFixture());
  await until(`!!document.querySelector('#me-review [data-testid="me-account-email"]')`);
  await shot('me-account-review');
  // Second phone viewport shows referral/support lower down the Me scroll.
  await ev(`document.querySelector('#me-review [data-testid="me-referral"]').scrollIntoView({block:'start'})`);
  await wait(150); await shot('me-account-lower-review');
  await size(320, 568); await wait(150);
  assert.equal(await ev(`document.querySelector('#me-review').scrollWidth > 320`), false);
  await shot('me-small-review');
  await size(390, 844); await wait(150);
  assert.equal(await ev(`document.querySelector('#me-review [data-testid="me-referral"]').getAttribute('aria-disabled')`), 'true');
  for (const [section, input] of [
    ['profile', 'First name'], ['email', 'New email address'], ['password', 'Current password'],
  ]) {
    await click(`me-account-${section}`);
    await until(`!!document.querySelector('#me-review [aria-label="${input}"]')`);
    await shot(`me-form-${section}-review`);
    await back();
  }
  await click('me-account-delete');
  await until(`document.querySelector('#me-review').textContent.includes('Deleting your account permanently')`);
  await shot('me-form-delete-review');
  await back();
  assert.deepEqual(await ev('__meReview.checks.accountActions'), ['profile', 'email', 'password', 'delete']);
  assert.equal(await ev('__meReview.checks.mutations'), 0);
  await ev(`__meReview.accountStatus('deleting')`);
  await click('me-account-email');
  await until(`document.querySelector('#me-review').textContent.includes('Retry account deletion')`);
  assert.equal(await ev(`document.querySelector('#me-review [aria-label="New email address"]').readOnly`), true);
  await back();
  await ev(`__meReview.accountStatus('active')`);
  await click('tab-settings');
  await ev(`__meReview.preferences({preferencesReady:false})`); await wait(150);
  for (const id of ['settings-language', 'audio-mode-mute', 'audio-mode-overlay']) {
    assert.equal(await ev(`document.querySelector('#me-review [data-testid="${id}"]').getAttribute('aria-disabled')`), 'true');
    await click(id);
  }
  assert.deepEqual(await ev('__meReview.checks.audio'), []);
  assert.equal(await ev('__meReview.checks.language'), 0);
  await click('tab-me');
  await ev(`__meReview.set({passwordEnabled:false})`); await wait(100);
  assert.equal(await ev(`document.querySelector('#me-review [data-testid="me-account-password"]').textContent.includes('Set password')`), true);
  await click('me-account-password');
  await until(`!!document.querySelector('#me-review [aria-label="New password"]')`);
  assert.equal(await ev(`!!document.querySelector('#me-review [aria-label="Current password"]')`), false);
  await back();
  await ev(`__meReview.set({signedIn:false})`); await wait(100);
  assert.equal(await ev(`document.querySelector('#me-review').textContent.includes('example@example.invalid')`), false);
  assert.equal(await ev(`document.querySelector('#me-review').textContent.includes('Example account')`), false);
  assert.equal(await ev(`!!document.querySelector('#me-review [data-testid="me-account-email"]')`), false);
  assert.equal(await ev(`!!document.querySelector('#me-review [data-testid="me-admin"]')`), false);
  await click('me-auth');
  assert.equal(await ev('__meReview.checks.signIn'), 1);
  await ev(`__meReview.set({signedIn:true})`); await wait(100);
  assert.equal(await ev(`!!document.querySelector('#me-review [data-testid="me-admin"]')`), false);
  await click('me-auth');
  assert.equal(await ev('__meReview.checks.signOut'), 1);
  assert.equal(await ev('__meReview.checks.mutations'), 0);
  console.log('Passed Me action routing, Settings preferences, isolated Account forms, guest visibility, absence of administration and disabled referral. No real account/billing/provider changes.');
} finally {
  browser.close();
}