import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { randomUUID } from "node:crypto";

// Never register a test worker or alter balances in the real billing schema.
const schema = `avt_guest_test_${process.pid}_${Date.now()}`;
assert.match(schema, /^avt_guest_test_\d+_\d+$/);
process.env.PGOPTIONS = `-c search_path=${schema}`;
process.env.SESSION_SECRET = "isolated-guest-trial-test-secret";
const { pool } = await import("@workspace/db");
const guest = await import("../src/lib/guest-access.ts");
const billing = await import("../src/lib/translation-billing.ts");

before(async () => {
  await pool.query(`CREATE SCHEMA "${schema}"`);
  for (const table of [
    "translation_starter_grants", "translation_credit_reservations",
    "translation_billing_worker", "account_deletion_state",
  ]) {
    await pool.query(`CREATE TABLE "${schema}"."${table}" (LIKE public."${table}" INCLUDING ALL)`);
  }
  const current = await pool.query("SELECT current_schema() AS schema");
  assert.equal(current.rows[0].schema, schema);
  await pool.query("INSERT INTO translation_billing_worker (worker_name, generation) VALUES ('translation', 'guest-test')");
});
after(async () => {
  await pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
  await pool.end();
});

test("signed guest tokens reject alteration, expiry and forged owner identities", () => {
  const id = guest.guestIdentity("test-device-token");
  const token = guest.issueGuestToken(id, 1000000);
  assert.equal(guest.verifyGuestToken(token, 1000001), id);
  assert.equal(guest.verifyGuestToken(`${token.slice(0, -1)}z`, 1000001), null);
  assert.equal(guest.verifyGuestToken(token, 1000000 + 30 * 86400000), null);
  assert.equal(guest.verifyGuestToken("owner_testing"), null);
  assert.throws(() => guest.guestIdentity("../bad-device"));
});

test("concurrent issuance grants exactly five minutes and does not refill", async () => {
  const ids = await Promise.all(Array.from({ length: 8 }, () => guest.claimGuestTrial("test-device-repeat")));
  assert.equal(new Set(ids).size, 1);
  await billing.reserveMinutes(ids[0], randomUUID(), 2, "guest-test");
  assert.deepEqual(await billing.getCreditBalance(ids[0]), { balance: 5, reserved: 2, available: 3 });
  assert.equal(await guest.claimGuestTrial("test-device-repeat"), ids[0]);
  assert.equal(await guest.readGuestMinutes(ids[0]), 5);
});

test("holds prevent overspending, settlement is idempotent, and spent trials cannot restart", async () => {
  const id = await guest.claimGuestTrial("test-device-spend");
  const job = randomUUID();
  await billing.reserveMinutes(id, job, 5, "guest-test");
  await assert.rejects(billing.reserveMinutes(id, randomUUID(), 1, "guest-test"), /0 available/);
  assert.equal(await billing.settleMinutes(id, job, false), "settlement_applied");
  assert.equal(await billing.settleMinutes(id, job, false), "settlement_applied");
  assert.equal(await guest.readGuestMinutes(id), 0);
  assert.equal(await billing.acknowledgeSettlement(id, job), "settled");
  assert.equal(await billing.releaseMinutes(id, job), "settled", "accepted work must not be refunded");
  await guest.claimGuestTrial("test-device-spend");
  await assert.rejects(billing.reserveMinutes(id, randomUUID(), 1, "guest-test"), /0 available/);
});

test("only unacknowledged work refunds once; rejected upload releases its hold", async () => {
  const id = await guest.claimGuestTrial("test-device-cancel");
  const beforeWork = randomUUID();
  await billing.reserveMinutes(id, beforeWork, 2, "guest-test");
  assert.equal(await billing.releaseMinutes(id, beforeWork), "cancelled");
  assert.equal(await guest.readGuestMinutes(id), 5);
  const afterDebit = randomUUID();
  await billing.reserveMinutes(id, afterDebit, 3, "guest-test");
  await billing.settleMinutes(id, afterDebit, false);
  assert.equal(await guest.readGuestMinutes(id), 2);
  await Promise.all([billing.releaseMinutes(id, afterDebit), billing.releaseMinutes(id, afterDebit)]);
  assert.equal(await guest.readGuestMinutes(id), 5);
  assert.equal(await billing.acknowledgeSettlement(id, afterDebit), "cancelled");
});

test("sign-in cannot grant a second trial; a claimed account device cannot start a guest trial", async () => {
  await guest.claimGuestTrial("test-device-crossover");
  await assert.rejects(billing.grantStarterMinutes("signed-in-test-account", "test-device-crossover"), /already been claimed/);
  await pool.query(
    "INSERT INTO translation_starter_grants (user_id, device_id, status) VALUES ($1, $2, 'granted')",
    ["existing-test-account", "test-device-signed-first"],
  );
  const id = await guest.claimGuestTrial("test-device-signed-first");
  assert.equal(await guest.readGuestMinutes(id), 0);
});

test("another guest cannot cancel or settle a job; worker replacement restores interrupted holds", async () => {
  const id = await guest.claimGuestTrial("test-device-restart");
  const other = await guest.claimGuestTrial("test-device-other");
  const job = randomUUID();
  await billing.reserveMinutes(id, job, 2, "guest-test");
  await assert.rejects(billing.releaseMinutes(other, job), /another user/);
  await assert.rejects(billing.settleMinutes(other, job), /matching credit reservation/);
  await billing.settleMinutes(id, job, false);
  await billing.registerTranslationWorkerGeneration("guest-replacement", String(Date.now()));
  assert.equal(await guest.readGuestMinutes(id), 5);
  assert.equal(await billing.acknowledgeSettlement(id, job), "cancelled");
});
