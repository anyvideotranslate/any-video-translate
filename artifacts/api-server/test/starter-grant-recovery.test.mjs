import test from "node:test";
import assert from "node:assert/strict";
import { applyClaimedStarterGrant } from "../src/lib/starter-grant-state.ts";
import {
  releaseTargetStatus,
  recoverReservationForWorkerGeneration,
  reservationRetryAllowed,
  startupRecoveryTarget,
  workerGenerationChanged,
  workerGenerationRequestIsStale,
} from "../src/lib/translation-credit-state.ts";

test("release-before-reserve leaves a tombstone that cannot be retried as a reservation", () => {
  const tombstoneStatus = releaseTargetStatus(undefined);
  assert.equal(tombstoneStatus, "released");
  assert.equal(reservationRetryAllowed(tombstoneStatus), false);
  assert.equal(reservationRetryAllowed("reserved"), true);
});

test("startup recovery releases pre-debit holds and compensates unresolved debits", () => {
  assert.equal(startupRecoveryTarget("reserved"), "released");
  assert.equal(startupRecoveryTarget("settling"), "cancel_requested");
  assert.equal(startupRecoveryTarget("settlement_uncertain"), "cancel_requested");
  assert.equal(startupRecoveryTarget("settlement_applied"), "refund_pending");
  assert.equal(startupRecoveryTarget("settled"), "settled");
});

test("same worker generation survives an API restart; a standalone worker restart recovers old holds", () => {
  assert.equal(workerGenerationChanged("worker-a", "worker-a"), false);
  assert.equal(
    recoverReservationForWorkerGeneration("reserved", "worker-a", "worker-a"),
    "reserved",
  );
  assert.equal(workerGenerationChanged("worker-a", "worker-b"), true);
  assert.equal(
    recoverReservationForWorkerGeneration("reserved", "worker-a", "worker-b"),
    "released",
  );
  assert.equal(
    recoverReservationForWorkerGeneration("settlement_applied", "worker-a", "worker-b"),
    "refund_pending",
  );
  assert.equal(workerGenerationRequestIsStale("200", "100"), true);
  assert.equal(workerGenerationRequestIsStale("100", "200"), false);
});

test("a grant response lost after RevenueCat applies it retries the same claim exactly once", async () => {
  let claimCommitted = false;
  let claimStatus = "pending";
  const transactions = new Map();
  const idempotencyKeys = [];
  let loseFirstResponse = true;

  const ensureClaim = async () => {
    claimCommitted = true; // transaction has committed unique user_id/device_id claim
    return claimStatus;
  };
  const apply = async () => {
    assert.equal(claimCommitted, true, "the account/device claim must commit before RevenueCat is called");
    const key = "starter-minutes:synthetic-clerk-user";
    idempotencyKeys.push(key);
    if (!transactions.has(key)) transactions.set(key, 5);
    if (loseFirstResponse) {
      loseFirstResponse = false;
      throw new Error("simulated response lost after remote application");
    }
  };
  const uncertain = async () => { claimStatus = "uncertain"; };
  const granted = async () => { claimStatus = "granted"; };

  await assert.rejects(
    applyClaimedStarterGrant(ensureClaim, apply, uncertain, granted),
    /response lost/,
  );
  assert.equal(claimStatus, "uncertain");
  assert.equal(transactions.get("starter-minutes:synthetic-clerk-user"), 5);

  await applyClaimedStarterGrant(ensureClaim, apply, uncertain, granted);
  assert.equal(claimStatus, "granted");
  assert.equal(transactions.get("starter-minutes:synthetic-clerk-user"), 5);
  assert.deepEqual(idempotencyKeys, [
    "starter-minutes:synthetic-clerk-user",
    "starter-minutes:synthetic-clerk-user",
  ]);
});