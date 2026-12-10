import { mock, test } from "node:test";
import assert from "node:assert/strict";
import { pool as realPool } from "@workspace/db";
import { purchaseHistory } from "../src/lib/minute-history-state.ts";

// Exercise the real service, SQL and unit conversion using PostgreSQL, not an
// invented history response. Only temporary tables are writable. No provider
// requests, real accounts, wallet changes or permanent schema changes.
let session;
let purchaseOutage = false;
// The real pool can use several connections; this fixture deliberately shares
// one isolated session, so serialize the service's concurrent reference writes.
let queryTail = Promise.resolve();
const query = (...args) => {
  const result = queryTail.then(() => session.query(...args));
  queryTail = result.then(() => undefined, () => undefined);
  return result;
};
mock.module("@workspace/db", { namedExports: { pool: {
  query,
  connect: async () => ({ query, release() {} }),
} } });
mock.module("../src/lib/revenuecat-credits.ts", { namedExports: {
  getRevenueCatPurchaseHistory: async userId => {
    assert.equal(userId, "history-fixture-owner");
    if (purchaseOutage) throw Error("Fixture purchase-history outage");
    return [purchaseHistory({
      id: "fixture-purchase", quantity: 2, status: "owned",
      purchased_at: Date.parse("2026-10-13T12:00:00Z"),
    }, "avt_minutes_60b")];
  },
} });
const { getMinuteHistory } = await import("../src/lib/minute-history.ts");

test("real history service preserves charges, refunds, ownership and seconds in PostgreSQL", async t => {
  session = await realPool.connect();
  try {
    // No public fallback: accidental dependencies on an uncopied real table fail.
    await session.query("SET search_path TO pg_temp");
    const tables = [
      "translation_credit_settings", "translation_credit_reservations",
      "translation_web_history", "translation_starter_grants",
      "translation_promo_grants", "billing_unit_conversions", "minute_history_references",
    ];
    for (const table of tables) {
      await session.query(`CREATE TEMP TABLE ${table} (LIKE public.${table} INCLUDING ALL)`);
    }
    const userId = "history-fixture-owner";
    for (const version of [1, 2]) {
      await t.test(`stored unit version ${version} returns authoritative seconds`, async () => {
        for (const table of tables) await session.query(`TRUNCATE ${table}`);
        const scale = version === 1 ? 60 : 1;
        const completed = version === 1 ? 120 : 24;
        const partial = version === 1 ? 60 : 9;
        await session.query(`INSERT INTO translation_credit_settings
          (id,welcome_minutes,unit_version,financial_state)
          VALUES (1,$1,$2,'active')`, [300 / scale, version]);
        const rows = [
          ["completed", "settled", completed, false, 0, false, null, {stage:"done"}],
          ["partial", "settled", partial, false, 0, false, null, {stage:"done",partial:true}],
          ["failed", "released", 120, false, 0, false, null, {stage:"failed",error:"Fixture failure"}],
          ["refunded", "cancelled", 120, false, 60, true, 60, {stage:"failed",error:"Fixture failure"}],
          ["owner-test", "settled", 120, true, 0, false, null, {stage:"done"}],
          ["uncertain", "settlement_uncertain", 120, false, 0, false, null, {}],
        ];
        for (const [id,status,seconds,exempt,promo,debited,refund,state] of rows) {
          await session.query(`INSERT INTO translation_credit_reservations
            (job_id,user_id,minutes,status,billing_exempt,promo_minutes,promo_debited,
             refunded_paid_minutes,refunded_at,created_at)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'2026-10-13T10:00:00Z')`,
          [id,userId,seconds/scale,status,exempt,promo/scale,debited,
            refund === null ? null : refund/scale,refund ? "2026-10-13T10:05:00Z" : null]);
          await session.query(`INSERT INTO translation_web_history
            (job_id,user_id,state,worker_generation) VALUES ($1,$2,$3,'fixture')`,
          [id,userId,JSON.stringify({...state,filename:`${id}.mp4`})]);
        }
        await session.query(`INSERT INTO translation_credit_reservations
          (job_id,user_id,minutes,status) VALUES ('other-account','someone-else',9999,'settled')`);
        await session.query(`INSERT INTO translation_starter_grants
          (user_id,device_id,status,granted_minutes,created_at)
          VALUES ($1,'fixture-device','granted',$2,'2026-10-13T08:00:00Z')`, [userId,300/scale]);
        await session.query(`INSERT INTO translation_promo_grants
          (id,user_id,email,minutes,remaining_minutes,admin_id,admin_email,note,expires_at,created_at)
          VALUES ('fixture-bonus',$1,'fixture@example.test',$2,$2,
            'fixture-admin','admin@example.test','Fixture only','2026-11-13','2026-10-13T09:00:00Z')`,
        [userId,1800/scale]);
        if (version === 2) {
          await session.query(`INSERT INTO billing_unit_conversions
            (operation_key,user_id,unit_version,before_amount,expected_amount,status,verified_at)
            VALUES ('seconds-billing:v2:fixture:wallet:minutes',$1,2,87,5220,'verified',
              '2026-10-13T11:00:00Z')`, [userId]);
        }
        const result = await getMinuteHistory(userId);
        assert.equal(result.unit_version, 2);
        assert.equal(result.purchaseHistoryAvailable, true);
        const item = name => result.items.find(row => row.description === name);
        assert.equal(item("completed.mp4").minutes, -completed);
        assert.equal(item("completed.mp4").status, "Completed");
        assert.equal(item("partial.mp4").minutes, -partial);
        assert.equal(item("partial.mp4").status, "Cancelled");
        assert.equal(item("failed.mp4").minutes, 0);
        assert.equal(item("failed.mp4").status, "Failed");
        assert.equal(item("refunded.mp4").minutes, -120);
        assert.equal(item("Refund · refunded.mp4").minutes, 60);
        assert.equal(item("Refund · refunded.mp4").status, "Refunded");
        assert.equal(item("owner-test.mp4").minutes, 0);
        assert.equal(item("Welcome minutes").minutes, 300);
        assert.equal(item("Tester bonus minutes").minutes, 1800);
        assert.equal(item("60-minute pack × 2").minutes, 7200);
        assert.equal(item("uncertain.mp4"), undefined);
        assert.equal(result.items.some(row => row.description.includes("other-account")), false);
        assert.equal(result.items.length, version === 2 ? 10 : 9);
        if (version === 2) assert.equal(item("Converted to seconds: 87:00").minutes, 0);
        assert.deepEqual(result.items.map(row => row.date),
          result.items.map(row => row.date).sort().reverse());
        for (const row of result.items) assert.match(row.reference,/^AVT-[A-F0-9]{12}$/);
        const references = await session.query("SELECT user_id,reference FROM minute_history_references");
        assert.equal(references.rowCount,result.items.length);
        assert.ok(references.rows.every(row => row.user_id === userId));
        const again = await getMinuteHistory(userId);
        assert.deepEqual(again,result);
        assert.equal((await session.query("SELECT * FROM minute_history_references")).rowCount,
          result.items.length);
      });
    }
    await t.test("purchase outage is disclosed without hiding the real ledger", async () => {
      purchaseOutage = true;
      const result = await getMinuteHistory(userId);
      assert.equal(result.purchaseHistoryAvailable,false);
      assert.equal(result.items.find(row => row.description === "completed.mp4").minutes,-24);
      assert.equal(result.items.some(row => row.description.includes("minute pack")),false);
    });
  } finally {
    if (session) session.release(true); // Closing drops every session-local table.
    await realPool.end();
  }
});
