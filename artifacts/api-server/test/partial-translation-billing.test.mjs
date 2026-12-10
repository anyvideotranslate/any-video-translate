// Real development SQL/locks; synthetic rows only, no RevenueCat spending.
import assert from "node:assert/strict";
import { test, mock, after } from "node:test";
import { randomUUID } from "node:crypto";
import { pool } from "@workspace/db";

let adjustments = [];
mock.module(new URL("../src/lib/revenuecat-credits.ts", import.meta.url).href, {
  namedExports: {
    getRevenueCatMinutes: async () => 100,
    adjustRevenueCatMinutes: async (id, amount, key) => { adjustments.push({ id, amount, key }); },
  },
});
const { settlePartialMinutes, acknowledgeSettlement, previewPartialMinutes, releaseMinutes } = await import("../src/lib/translation-billing.ts");
after(() => pool.end());

async function fixture(t, { minutes = 10, promo = 0, exempt = false } = {}) {
  const id = randomUUID().replaceAll("-", ""), user = `isolated-partial-${id}`, grant = `grant-${id}`;
  adjustments = [];
  await pool.query(`INSERT INTO translation_credit_reservations
    (job_id,user_id,minutes,status,promo_minutes,billing_exempt)
    VALUES($1,$2,$3,'reserved',$4,$5)`, [id, user, minutes, promo, exempt]);
  if (promo) {
    await pool.query(`INSERT INTO translation_promo_grants
      (id,user_id,email,minutes,remaining_minutes,admin_id,admin_email,note)
      VALUES($1,$2,'synthetic@example.test',20,20,'test','synthetic@example.test','isolated regression')`, [grant, user]);
    await pool.query("INSERT INTO translation_promo_allocations(job_id,grant_id,minutes) VALUES($1,$2,$3)", [id, grant, promo]);
  }
  t.after(async () => {
    await pool.query("DELETE FROM translation_promo_allocations WHERE job_id=$1", [id]);
    await pool.query("DELETE FROM translation_credit_reservations WHERE job_id=$1", [id]);
    await pool.query("DELETE FROM translation_promo_grants WHERE id=$1", [grant]);
  });
  return { id, user, grant, row: async () => (await pool.query("SELECT * FROM translation_credit_reservations WHERE job_id=$1", [id])).rows[0] };
}

test("partial paid settlement consumes only saved amount; concurrent/lost-response retries debit once", async t => {
  const f = await fixture(t);
  const results = await Promise.all(Array.from({ length: 3 }, () => settlePartialMinutes(f.user, f.id, 4)));
  for (const r of results) assert.deepEqual(r, { state: "settlement_applied", consumedMinutes: 4, releasedMinutes: 6 });
  assert.equal(adjustments.length, 1);
  assert.equal(adjustments[0].amount, -4);
  assert.equal(await acknowledgeSettlement(f.user, f.id), "settled");
  assert.equal((await settlePartialMinutes(f.user, f.id, 4)).state, "settled");
  assert.equal(adjustments.length, 1);
  const row = await f.row();
  assert.equal(row.minutes, 4); assert.equal(row.partial_original_minutes, 10);
  await assert.rejects(settlePartialMinutes(f.user, f.id, 3), /already finalized/);
  await assert.rejects(settlePartialMinutes("other-owner", f.id, 4), /matching/);
});

test("system failure refunds finalized 27-second charge once through the normal ledger", async t => {
  const f = await fixture(t, { minutes: 51 });
  await settlePartialMinutes(f.user, f.id, 27);
  await acknowledgeSettlement(f.user, f.id);
  assert.equal(await releaseMinutes(f.user, f.id), "settled", "ordinary Cancel cannot refund a finalized result");
  for (const result of await Promise.all(Array.from({length: 4},
    () => releaseMinutes(f.user, f.id, undefined, true)))) assert.equal(result, "cancelled");
  const row = await f.row();
  assert.equal(row.minutes, 27);
  assert.equal(row.refunded_paid_minutes, 27);
  assert.equal(row.system_failure_refund, true);
  assert.equal(row.refunded_promo_minutes, 0);
  assert.ok(row.refunded_at);
  assert.deepEqual(adjustments.map(a => a.amount), [-27, 27]);
  assert.equal(adjustments[1].key, `translation-refund:${f.id}`);
});

test("system failure restores mixed paid/promo balance with original expiry and no double refund", async t => {
  const f = await fixture(t, { promo: 6 });
  await settlePartialMinutes(f.user, f.id, 8);
  await acknowledgeSettlement(f.user, f.id);
  const before = (await pool.query("SELECT remaining_minutes,expires_at FROM translation_promo_grants WHERE id=$1", [f.grant])).rows[0];
  assert.equal(before.remaining_minutes, 14);
  await releaseMinutes(f.user, f.id, undefined, true);
  await releaseMinutes(f.user, f.id, undefined, true);
  const after = (await pool.query("SELECT remaining_minutes,expires_at FROM translation_promo_grants WHERE id=$1", [f.grant])).rows[0];
  assert.equal(after.remaining_minutes, 20);
  assert.deepEqual(after.expires_at, before.expires_at);
  assert.equal((await f.row()).refunded_promo_minutes, 6);
  assert.deepEqual(adjustments.map(a => a.amount), [-2, 2]);
});

test("ordinary user cancellation never restores consumed promotional minutes", async t => {
  const f = await fixture(t, { promo: 6 });
  await settlePartialMinutes(f.user, f.id, 3);
  await acknowledgeSettlement(f.user, f.id);
  assert.equal(await releaseMinutes(f.user, f.id), "settled");
  assert.equal((await f.row()).refunded_promo_minutes, 0);
  assert.equal((await pool.query("SELECT remaining_minutes FROM translation_promo_grants WHERE id=$1", [f.grant])).rows[0].remaining_minutes, 17);
});

test("failure before settlement releases the hold without creating paid or promotional credit", async t => {
  const f = await fixture(t, { promo: 6 });
  assert.equal(await releaseMinutes(f.user, f.id, undefined, true), "cancelled");
  assert.equal(adjustments.length, 0);
  assert.equal((await f.row()).refunded_promo_minutes, 0);
  assert.equal((await pool.query("SELECT remaining_minutes FROM translation_promo_grants WHERE id=$1", [f.grant])).rows[0].remaining_minutes, 20);
  await assert.rejects(releaseMinutes("another-user", f.id, undefined, true), /another user/);
});

test("unused promo allocations are released without refunding consumed promo", async t => {
  const f = await fixture(t, { promo: 6 });
  const r = await settlePartialMinutes(f.user, f.id, 3);
  assert.equal(r.consumedMinutes, 3); assert.equal(r.releasedMinutes, 7);
  assert.equal(adjustments.length, 0);
  assert.equal((await pool.query("SELECT remaining_minutes FROM translation_promo_grants WHERE id=$1", [f.grant])).rows[0].remaining_minutes, 17);
  assert.equal((await f.row()).promo_minutes, 3);
  await settlePartialMinutes(f.user, f.id, 3);
  assert.equal((await pool.query("SELECT remaining_minutes FROM translation_promo_grants WHERE id=$1", [f.grant])).rows[0].remaining_minutes, 17);
});

test("mixed promo and paid prefix debits promo first and only the needed paid remainder", async t => {
  const f = await fixture(t, { promo: 2 });
  await settlePartialMinutes(f.user, f.id, 4);
  assert.equal(adjustments.length, 1); assert.equal(adjustments[0].amount, -2);
  assert.equal((await f.row()).promo_minutes, 2);
});

test("zero playable content releases all holds, including unused promo, without a debit", async t => {
  const f = await fixture(t, { promo: 6 });
  assert.deepEqual(await settlePartialMinutes(f.user, f.id, 0),
    { state: "cancelled", consumedMinutes: 0, releasedMinutes: 10 });
  assert.equal((await f.row()).status, "released");
  assert.equal(adjustments.length, 0);
  assert.equal((await pool.query("SELECT remaining_minutes FROM translation_promo_grants WHERE id=$1", [f.grant])).rows[0].remaining_minutes, 20);
});

test("unlimited testing never pretends to consume or refund credits", async t => {
  const f = await fixture(t, { exempt: true });
  const r = await settlePartialMinutes(f.user, f.id, 4);
  assert.equal(r.consumedMinutes, 0); assert.equal(r.releasedMinutes, 0);
  assert.equal(adjustments.length, 0);
});

test("completed amount cannot exceed quote or change after finalization", async t => {
  const f = await fixture(t);
  await assert.rejects(settlePartialMinutes(f.user, f.id, 11), /exceeds/);
  assert.equal((await f.row()).minutes, 10);
  await assert.rejects(settlePartialMinutes(f.user, f.id, NaN), /Invalid/);
  await assert.rejects(settlePartialMinutes(f.user, f.id, -1), /Invalid/);
});

test("confirmation preview is owned, read-only and reflects paid versus free reservations", async t => {
  const f = await fixture(t);
  assert.deepEqual(await previewPartialMinutes(f.user, f.id, 4),
    { consumedMinutes: 4, releasedMinutes: 6, billingExempt: false });
  assert.equal((await f.row()).minutes, 10);
  assert.equal((await f.row()).status, "reserved");
  assert.equal((await f.row()).partial_original_minutes, null);
  assert.equal(adjustments.length, 0);
  await assert.rejects(previewPartialMinutes("different-owner", f.id, 4), /matching/);
  const free = await fixture(t, { exempt: true });
  assert.deepEqual(await previewPartialMinutes(free.user, free.id, 4),
    { consumedMinutes: 0, releasedMinutes: 0, billingExempt: true });
  assert.equal(adjustments.length, 0);
});

test("confirmation preview cannot change an already finalized partial charge", async t => {
  const f = await fixture(t);
  await settlePartialMinutes(f.user, f.id, 3);
  assert.deepEqual(await previewPartialMinutes(f.user, f.id, 9),
    { consumedMinutes: 3, releasedMinutes: 7, billingExempt: false });
  assert.equal(adjustments.length, 1);
});
