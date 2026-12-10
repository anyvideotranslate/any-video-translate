import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { pool } from "../lib/db/src/index";
import {
  getCreditBalance, grantStarterMinutes, releaseMinutes, reserveMinutes, settleMinutes,
} from "../artifacts/api-server/src/lib/translation-billing";

// Uses only fresh synthetic customers; no store purchase or paid translation.
// Requires a restricted RevenueCat v2 server key in Replit Secrets.
const userId = `avt_verify_${randomUUID()}`;
const deviceId = `avt_verify_device_${randomUUID()}`;
const jobs = Array.from({ length: 5 }, () => `verify_${randomUUID()}`);
const api = `https://api.revenuecat.com/v2/projects/${process.env.REVENUECAT_PROJECT_ID}`;

async function main() {
  if (!process.env.REVENUECAT_SECRET_API_KEY) throw new Error("Server RevenueCat key is not configured.");
  try {
    assert.equal((await grantStarterMinutes(userId, deviceId)).balance, 5);
    assert.equal((await grantStarterMinutes(userId, deviceId)).balance, 5, "Same device must not renew starter credits");
    assert.equal((await grantStarterMinutes(userId, `${deviceId}_reinstall`)).balance, 5, "Same account must not renew starter credits");
    await assert.rejects(() => grantStarterMinutes(`${userId}_other`, deviceId), /already been claimed/);
    await reserveMinutes(userId, jobs[0]!, 2);
    assert.deepEqual(await getCreditBalance(userId), { balance: 5, reserved: 2, available: 3 });
    await assert.rejects(() => reserveMinutes(userId, jobs[1]!, 4), /needs 4 credits/);
    await settleMinutes(userId, jobs[0]!);
    await settleMinutes(userId, jobs[0]!);
    assert.deepEqual(await getCreditBalance(userId), { balance: 3, reserved: 0, available: 3 });
    await reserveMinutes(userId, jobs[2]!, 1);
    await releaseMinutes(userId, jobs[2]!);
    await releaseMinutes(userId, jobs[2]!);
    assert.deepEqual(await getCreditBalance(userId), { balance: 3, reserved: 0, available: 3 });
    await reserveMinutes(userId, jobs[3]!, 1);
    assert.equal(await settleMinutes(userId, jobs[3]!, false), "settlement_applied");
    assert.equal((await getCreditBalance(userId)).balance, 2);
    await releaseMinutes(userId, jobs[3]!);
    await releaseMinutes(userId, jobs[3]!);
    assert.deepEqual(await getCreditBalance(userId), { balance: 3, reserved: 0, available: 3 }, "Cancellation must refund an unacknowledged debit once");
    await releaseMinutes(userId, jobs[4]!);
    await assert.rejects(() => reserveMinutes(userId, jobs[4]!, 1), /cancelled|released|conflicting/i);
    console.log("PASS: once-only starter grants, whole-job admission, idempotent settlement/refund, free release, and cancellation tombstones.");
  } finally {
    // Cleanup is strictly bounded to the fresh synthetic ID created above.
    await pool.query("DELETE FROM translation_credit_reservations WHERE user_id = $1", [userId]);
    await pool.query("DELETE FROM translation_starter_grants WHERE user_id = $1", [userId]);
    const response = await fetch(`${api}/customers/${encodeURIComponent(userId)}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${process.env.REVENUECAT_SECRET_API_KEY}` },
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok && response.status !== 404) {
      console.warn(`Synthetic RevenueCat customer cleanup returned ${response.status}.`);
    }
    await pool.end();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : "Billing verification failed.");
  process.exitCode = 1;
});