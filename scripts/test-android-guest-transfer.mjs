import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const require = createRequire(new URL('../lib/db/package.json', import.meta.url));
const { build } = createRequire(new URL('../artifacts/api-server/package.json', import.meta.url))('esbuild');
const { Pool } = require('pg');
const admin = new Pool({ connectionString: process.env.DATABASE_URL });
const schema = `guest_transfer_test_${randomUUID().replaceAll('-', '')}`;
const pool = new Pool({ connectionString: process.env.DATABASE_URL, options: `-c search_path=${schema}` });
let api;
async function load(entry) {
  const result = await build({ entryPoints: [entry], bundle: true, write: false, platform: 'node', format: 'cjs',
    plugins: [{ name: 'isolated-db', setup(b) { b.onResolve({ filter: /^@workspace\/db$/ }, () => ({ path: 'isolated-test-pool', external: true })); } }] });
  const module = { exports: {} };
  new Function('require', 'module', 'exports', result.outputFiles[0].text)(
    name => name === 'isolated-test-pool' ? { pool } : require(name), module, module.exports);
  return module.exports;
}
before(async () => {
  await admin.query(`CREATE SCHEMA ${schema}`);
  await pool.query(`
    CREATE TABLE translation_credit_settings(id integer primary key,unit_version integer,financial_state text,welcome_minutes integer);
    INSERT INTO translation_credit_settings VALUES(1,2,'active',300);
    CREATE TABLE account_deletion_state(user_id text primary key,status text);
    CREATE TABLE translation_credit_reservations(job_id text primary key,user_id text,status text);
    CREATE TABLE translation_starter_grants(user_id text primary key,device_id text unique,status text,guest_remaining_minutes integer,
      granted_minutes integer default 5,updated_at timestamptz default now());
    CREATE TABLE guest_account_transfers(guest_id text primary key,user_id text,seconds integer);
    CREATE TABLE translation_promo_grants(id text primary key,user_id text,email text,minutes integer,remaining_minutes integer,
      admin_id text,admin_email text,note text,expires_at timestamptz);
  `);
  // Only this isolated test process uses the fixture signing secret.
  process.env.SESSION_SECRET = 'isolated-guest-transfer-test-only';
  const transfer = await load('artifacts/api-server/src/lib/guest-transfer.ts');
  const guest = await load('artifacts/api-server/src/lib/guest-access.ts');
  api = { ...transfer, ...guest };
});
after(async () => {
  await pool.end();
  await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  await admin.end();
});
test('first guest claim grants 300 seconds, reinstall claim returns same balance and no gift', async () => {
  const first = await api.claimGuestTrial('android-device-first');
  const reinstall = await api.claimGuestTrial('android-device-first');
  assert.equal(first.id, reinstall.id);
  assert.equal(first.giftGranted, true);
  assert.equal(reinstall.giftGranted, false);
  assert.equal(await api.readGuestMinutes(first.id), 300);
});
test('guest to new account moves remaining funds once, suppresses a second gift and retains the device claim', async () => {
  const { id } = await api.claimGuestTrial('android-device-new-account');
  await pool.query("UPDATE translation_starter_grants SET guest_remaining_minutes=137 WHERE user_id=$1", [id]);
  const results = await Promise.all([api.transferGuest(id, 'user_new'), api.transferGuest(id, 'user_new')]);
  assert.equal(results.filter(r => r.transferred).length, 1);
  assert.equal(await api.readGuestMinutes(id), 0);
  const funds = await pool.query("SELECT sum(remaining_minutes)::int AS balance FROM translation_promo_grants WHERE user_id='user_new'");
  assert.equal(funds.rows[0].balance, 137);
  const account = await pool.query("SELECT granted_minutes FROM translation_starter_grants WHERE user_id='user_new'");
  assert.equal(account.rows[0].granted_minutes, 0);
  assert.equal((await api.claimGuestTrial('android-device-new-account')).giftGranted, false);
  assert.equal(await api.guestTransferOwner(id), 'user_new');
  assert.deepEqual(await api.transferredGuestIds('user_new'), [id]);
});
test('an account with an earlier gift still receives guest funds, with no second signup gift or expiry', async () => {
  await pool.query("INSERT INTO translation_starter_grants(user_id,device_id,status,granted_minutes) VALUES('user_existing','old-account-device','granted',300)");
  const { id } = await api.claimGuestTrial('android-device-existing-account');
  await pool.query("UPDATE translation_starter_grants SET guest_remaining_minutes=73 WHERE user_id=$1", [id]);
  const result = await api.transferGuest(id, 'user_existing');
  assert.equal(result.seconds, 73);
  const rows = await pool.query("SELECT minutes,remaining_minutes,expires_at FROM translation_promo_grants WHERE user_id='user_existing'");
  assert.deepEqual(rows.rows, [{ minutes: 73, remaining_minutes: 73, expires_at: null }]);
  const original = await pool.query("SELECT granted_minutes FROM translation_starter_grants WHERE user_id='user_existing'");
  assert.equal(original.rows[0].granted_minutes, 300);
  assert.match(api.transferConfirmation(73), /Your 1:13 free minutes and videos are now in your account/);
});
test('unfinished or uncertain billing blocks transfer without moving any funds', async () => {
  const { id } = await api.claimGuestTrial('android-device-busy');
  for (const status of ['reserved', 'settling', 'settlement_uncertain', 'settlement_applied', 'cancel_requested', 'refund_pending']) {
    await pool.query("INSERT INTO translation_credit_reservations VALUES('busy',$1,$2)", [id, status]);
    await assert.rejects(api.transferGuest(id, 'user_busy'), e => e.statusCode === 409);
    assert.equal(await api.readGuestMinutes(id), 300);
    assert.equal(await api.guestTransferOwner(id), null);
    await pool.query("DELETE FROM translation_credit_reservations WHERE job_id='busy'");
  }
});
test('another account cannot claim an already transferred guest; zero-balance libraries still transfer', async () => {
  const { id } = await api.claimGuestTrial('android-device-empty');
  await pool.query("UPDATE translation_starter_grants SET guest_remaining_minutes=0 WHERE user_id=$1", [id]);
  assert.equal((await api.transferGuest(id, 'user_empty')).seconds, 0);
  await assert.rejects(api.transferGuest(id, 'user_other'), e => e.statusCode === 409);
  assert.equal(await api.guestTransferOwner(id), 'user_empty');
});
test('account deletion blocks guest transfer', async () => {
  const { id } = await api.claimGuestTrial('android-device-deleting');
  await pool.query("INSERT INTO account_deletion_state VALUES('user_deleted','deleting')");
  await assert.rejects(api.transferGuest(id, 'user_deleted'), e => e.statusCode === 403);
  assert.equal(await api.readGuestMinutes(id), 300);
});

test('returning-device sessions preserve the transferred gift and Library, but allow zero-balance guest browsing', async () => {
  const deviceId = 'android-returning-build12';
  const { id } = await api.claimGuestTrial(deviceId);
  await api.transferGuest(id, 'user_returning_build12');
  const routes = new Map();
  const typescript = createRequire(new URL('../artifacts/blank-expo-app/package.json', import.meta.url))('typescript');
  const source = typescript.transpileModule(readFileSync('artifacts/api-server/src/routes/guest.ts', 'utf8'), {
    compilerOptions: { module: typescript.ModuleKind.CommonJS },
  }).outputText;
  const dependencies = {
    express: { Router: () => ({ post(path, fn) { routes.set(`POST ${path}`, fn); },
      get(path, fn) { routes.set(`GET ${path}`, fn); } }) },
    '../lib/guest-access': api, '../lib/guest-transfer': api,
    '../lib/translation-billing': { getCreditBalance: async guestId => {
      const balance = await api.readGuestMinutes(guestId);
      return { balance, available: balance, reserved: 0, unit_version: 2, financialReady: true };
    } },
    '../lib/logger': { logger: { error() {} } }, '@workspace/db': { pool },
    '@clerk/express': { getAuth: () => ({ userId: null }) },
  };
  runInNewContext(source, { exports: {}, Date, Map, require(name) {
    assert(name in dependencies, name); return dependencies[name];
  } });
  const request = async (route, body = {}, token) => {
    let status = 200, result;
    const res = { setHeader() {}, status(value) { status = value; return res; },
      json(value) { result = value; } };
    await routes.get(route)({ body, socket: { remoteAddress: 'returning-fixture' },
      header: () => token }, res);
    return { status, result };
  };
  // Older apps retain their existing explicit signal rather than claiming a gift.
  assert.equal((await request('POST /session', { deviceId })).status, 409);
  for (let reinstall = 0; reinstall < 2; reinstall++) {
    const response = await request('POST /session', { deviceId, allowTransferred: true });
    assert.equal(response.status, 200);
    assert.equal(response.result.giftGranted, false);
    assert.equal(response.result.trialTransferred, true);
    assert.equal(response.result.available, 0);
    assert.equal(response.result.trialMinutes, 0);
    const emptyId = api.verifyGuestToken(response.result.token);
    assert.notEqual(emptyId, id); // No access to the old guest's transferred media.
    assert.equal(emptyId, api.returningGuestIdentity(id));
    assert.equal(api.guestTokenWasTransferred(response.result.token), true);
    const credits = await request('GET /credits', {}, response.result.token);
    assert.equal(credits.result.available, 0);
    assert.equal(credits.result.trialTransferred, true);
    assert.equal((await pool.query("SELECT user_id FROM translation_starter_grants WHERE user_id=$1", [emptyId])).rows.length, 0);
  }
  assert.equal(await api.readGuestMinutes(id), 0);
  assert.equal(await api.guestTransferOwner(id), 'user_returning_build12');
  const account = await pool.query("SELECT remaining_minutes FROM translation_promo_grants WHERE user_id='user_returning_build12'");
  assert.deepEqual(account.rows, [{ remaining_minutes: 300 }]);
});
test('diagnostics project only safe code/step/status/build fields, never error payloads', async () => {
  const { sanitizeAuthDiagnostic } = await load('artifacts/api-server/src/lib/auth-diagnostic.ts');
  const result = sanitizeAuthDiagnostic({ reference: 'AVT-123456ABCDEF', step: 'return_to_app', oauthStatus: 'success',
    clerkCodes: ['form_identifier_not_found', 'person@example.test', 'Bearer secret', 'oauth_invalid_redirect_uri'],
    appVersion: '1.0.3', buildNumber: '10', token: 'never-store-this', email: 'never-store-this', url: 'never-store-this' });
  assert.deepEqual(Object.keys(result).sort(), ['reference','step','clerkCodes','oauthStatus','appVersion','buildNumber'].sort());
  assert.deepEqual(result.clerkCodes, ['form_identifier_not_found', 'oauth_invalid_redirect_uri']);
  assert.equal(JSON.stringify(result).includes('never-store'), false);
  assert.equal(sanitizeAuthDiagnostic({ ...result, reference: 'not-a-reference' }), null);
});
