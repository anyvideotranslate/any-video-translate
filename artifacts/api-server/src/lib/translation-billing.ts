import { pool } from "@workspace/db";
import { logger } from "./logger";
import {
  adjustRevenueCatMinutes,
  getRevenueCatMinutes,
} from "./revenuecat-credits";
import { applyClaimedStarterGrant } from "./starter-grant-state";
import {
  releaseTargetStatus,
  reservationRetryAllowed,
  recoverReservationForWorkerGeneration,
  startupRecoveryTarget,
  type ReservationStatus,
  workerGenerationChanged,
  workerGenerationRequestIsStale,
} from "./translation-credit-state";
import { accountAdvisoryKey } from "./account-state";
import { hasOwnerTestingAccess, OWNER_TEST_AVAILABLE_MINUTES } from "./owner-testing";
import { isGuestIdentity, readGuestMinutes } from "./guest-access";
import { welcomeMinutes, promoBalance, allocatePromo, debitPromo, refundFailedPromo } from "./promo-minutes";
import { assertSecondsBilling, billingConfiguration, formatSeconds } from "./billing-units";

type PoolClient = {
  query<Row = unknown>(sql: string, values?: any[]): Promise<{ rows: Row[] }>;
  release(): void;
};
const WORKER_NAME = "translation";
const WORKER_GENERATION_LOCK = "translation-worker-generation";
export const RESERVATION_LEASE_SEC = 5 * 60;
export const RESERVATION_MAX_LEASE_LIFETIME_SEC = 35 * 60;
/** Upload plus Cloud Tasks queue wait, before processing starts. */
export const RESERVATION_QUEUED_LEASE_SEC = 60 * 60;
const LEASE_LAPSED_MESSAGE = "This translation was interrupted. You weren’t charged. Please try again.";
const HOLD_STATUSES = [
  "reserved",
  "settling",
  "settlement_uncertain",
  "settlement_applied",
  "cancel_requested",
  "refund_pending",
] as const;

type BillingState = "settlement_applied" | "settled" | "cancelled" | "pending";

function operationKey(userId: string, jobId: string): string {
  return `translation-credit-operation:${userId}:${jobId}`;
}

async function withUserAdvisoryLock<T>(
  userId: string,
  callback: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  const key = accountAdvisoryKey(userId);
  try {
    await client.query("SELECT pg_advisory_lock(hashtextextended($1, 0))", [key]);
    return await callback(client);
  } finally {
    try {
      await client.query("SELECT pg_advisory_unlock(hashtextextended($1, 0))", [key]);
    } finally {
      client.release();
    }
  }
}

async function ensureAccountNotDeleting(client: PoolClient, userId: string): Promise<void> {
  if (isGuestIdentity(userId)) {
    const moved = await client.query("SELECT guest_id FROM guest_account_transfers WHERE guest_id=$1", [userId]);
    if (moved.rows.length) throw Object.assign(new Error("This guest trial has moved into an account. Sign in to continue."), { statusCode: 409 });
  }
  const result = await client.query<{ status: string }>(
    "SELECT status FROM account_deletion_state WHERE user_id = $1",
    [userId],
  );
  if (result.rows[0]) {
    const error = new Error("This account is being deleted or has been deleted.");
    Object.assign(error, { statusCode: 403 });
    throw error;
  }
}

async function withTransaction<T>(callback: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await callback(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function withClientTransaction<T>(
  client: PoolClient,
  callback: (client: PoolClient) => Promise<T>,
): Promise<T> {
  await client.query("BEGIN");
  try {
    const result = await callback(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

async function withOperationLock<T>(
  userId: string,
  jobId: string,
  callback: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  const lockKey = operationKey(userId, jobId);
  try {
    await client.query("SELECT pg_advisory_lock(hashtextextended($1, 0))", [lockKey]);
    return await callback(client);
  } finally {
    try {
      await client.query("SELECT pg_advisory_unlock(hashtextextended($1, 0))", [lockKey]);
    } finally {
      client.release();
    }
  }
}

async function readReservation(client: PoolClient, userId: string, jobId: string) {
  const result = await client.query<{
    user_id: string;
    minutes: number;
    billing_exempt: boolean;
    promo_minutes: number;
    system_failure_refund: boolean;
    status: ReservationStatus;
  }>(
    `SELECT user_id, minutes, status, billing_exempt, promo_minutes, system_failure_refund
     FROM translation_credit_reservations
     WHERE job_id = $1`,
    [jobId],
  );
  const row = result.rows[0];
  if (!row || row.user_id !== userId) {
    throw new Error("No matching credit reservation exists for this translation.");
  }
  return row;
}

async function reconcileReservationLocked(
  client: PoolClient,
  userId: string,
  jobId: string,
): Promise<BillingState> {
  let reservation = await readReservation(client, userId, jobId);
  if (reservation.status === "settled") return "settled";
  if (reservation.status === "released" || reservation.status === "cancelled") {
    if (reservation.system_failure_refund)
      await withClientTransaction(client, tx => refundFailedPromo(userId, jobId, tx));
    return "cancelled";
  }

  if (isGuestIdentity(userId)) {
    // Local trial debit/refund and its reservation state commit together.
    // There is no RevenueCat customer and no uncertain remote balance write.
    await withClientTransaction(client, async (tx) => {
      const current = await readReservationForUpdate(tx, userId, jobId);
      if (current.status === "settling" || current.status === "settlement_uncertain") {
        const debit = await tx.query(
          `UPDATE translation_starter_grants
           SET guest_remaining_minutes = guest_remaining_minutes - $2, updated_at = now()
           WHERE user_id = $1 AND guest_remaining_minutes >= $2 RETURNING user_id`,
          [userId, current.minutes],
        );
        if (!debit.rows.length) throw new Error("The guest trial has insufficient minutes.");
        await tx.query(
          `UPDATE translation_credit_reservations SET status = 'settlement_applied', updated_at = now()
           WHERE job_id = $1 AND user_id = $2`, [jobId, userId],
        );
      } else if (current.status === "refund_pending" || current.status === "cancel_requested") {
        if (current.status === "refund_pending") {
          await tx.query(
            `UPDATE translation_starter_grants
             SET guest_remaining_minutes = guest_remaining_minutes + $2, updated_at = now()
             WHERE user_id = $1`, [userId, current.minutes],
          );
        }
        await tx.query(
          `UPDATE translation_credit_reservations SET status = 'cancelled', updated_at = now()
           WHERE job_id = $1 AND user_id = $2`, [jobId, userId],
        );
      }
    });
    reservation = await readReservation(client, userId, jobId);
    if (reservation.status === "settled") return "settled";
    if (reservation.status === "released" || reservation.status === "cancelled") return "cancelled";
    return reservation.status === "settlement_applied" ? "settlement_applied" : "pending";
  }

  // Persist exemption at admission: later configuration/account changes must
  // not debit a free test job or forgive an existing paid reservation.
  if (reservation.billing_exempt) {
    const next = reservation.status === "settling" || reservation.status === "settlement_uncertain"
      ? "settlement_applied"
      : reservation.status === "cancel_requested" || reservation.status === "refund_pending"
        ? "cancelled" : null;
    if (next) {
      await client.query(
        `UPDATE translation_credit_reservations SET status = $3, updated_at = now()
         WHERE job_id = $1 AND user_id = $2 AND status = $4`,
        [jobId, userId, next, reservation.status],
      );
      reservation = await readReservation(client, userId, jobId);
      // Release can change the row before the conditional update. Never tell
      // the worker to publish output after a concurrent cancellation.
      if (reservation.status === "cancel_requested" || reservation.status === "refund_pending") {
        return reconcileReservationLocked(client, userId, jobId);
      }
      if (reservation.status === "cancelled" || reservation.status === "released") return "cancelled";
      if (reservation.status === "settled") return "settled";
      return reservation.status === "settlement_applied" ? "settlement_applied" : "pending";
    }
    return reservation.status === "settlement_applied" ? "settlement_applied" : "pending";
  }

  if (
    reservation.status === "settling" ||
    reservation.status === "settlement_uncertain" ||
    reservation.status === "cancel_requested"
  ) {
    await withClientTransaction(client, tx => debitPromo(userId, jobId, tx));
    const paidMinutes = reservation.minutes - reservation.promo_minutes;
    try {
      if (paidMinutes > 0) await adjustRevenueCatMinutes(
        userId,
        -paidMinutes,
        `translation-minutes:${jobId}`,
      );
    } catch (error) {
      // Keep the attempt durable and held. Retrying uses the identical key so
      // an applied-but-response-lost debit cannot be applied a second time.
      await withClientTransaction(client, async (tx) => {
        await tx.query(
          `UPDATE translation_credit_reservations
           SET status = CASE WHEN status = 'cancel_requested'
             THEN 'cancel_requested' ELSE 'settlement_uncertain' END,
             updated_at = now()
           WHERE job_id = $1 AND user_id = $2
             AND status IN ('settling', 'settlement_uncertain', 'cancel_requested')`,
          [jobId, userId],
        );
      });
      logger.warn({ error, jobId }, "RevenueCat settlement remains uncertain; retaining the credit hold");
      return "pending";
    }

    await withClientTransaction(client, async (tx) => {
      await tx.query(
        `UPDATE translation_credit_reservations
         SET status = CASE WHEN status = 'cancel_requested'
           THEN 'refund_pending' ELSE 'settlement_applied' END,
           updated_at = now()
         WHERE job_id = $1 AND user_id = $2
           AND status IN ('settling', 'settlement_uncertain', 'cancel_requested')`,
        [jobId, userId],
      );
    });
    reservation = await readReservation(client, userId, jobId);
  }

  if (reservation.status === "refund_pending") {
    try {
      const paidMinutes = reservation.minutes - reservation.promo_minutes;
      if (paidMinutes > 0) await adjustRevenueCatMinutes(
        userId,
        paidMinutes,
        `translation-refund:${jobId}`,
      );
    } catch (error) {
      logger.warn({ error, jobId }, "RevenueCat cancellation refund remains pending");
      return "pending";
    }
    await withClientTransaction(client, async (tx) => {
      await tx.query(
        `UPDATE translation_credit_reservations
         SET status = 'cancelled', refunded_paid_minutes = minutes - promo_minutes,
           refunded_at = now(), updated_at = now()
         WHERE job_id = $1 AND user_id = $2 AND status = 'refund_pending'`,
        [jobId, userId],
      );
      if (reservation.system_failure_refund) await refundFailedPromo(userId, jobId, tx);
    });
    return "cancelled";
  }
  if (reservation.status === "settlement_applied") return "settlement_applied";
  if (reservation.status === "settled") return "settled";
  if (reservation.status === "released" || reservation.status === "cancelled") return "cancelled";
  return "pending";
}

export async function getCreditBalance(userId: string): Promise<{
  balance: number;
  reserved: number;
  available: number;
  unlimited?: boolean;
  paidBalance?: number;
  bonusMinutes?: number;
  bonusGrants?: { minutes: number; remainingMinutes: number; expiresAt: string | null; message: string }[];
  unit_version?: number;
  financialReady?: boolean;
}> {
  // Do not hold one pool connection while owner verification uses another.
  const owner = !isGuestIdentity(userId) && await hasOwnerTestingAccess(userId);
  const client = await pool.connect();
  await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
  try {
  // Same lock as the private cutover. The shared lock prevents provider/SQL
  // unit changes between this read's configuration and monetary queries.
  await client.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('billing-currency-cutover-v2',0))");
  const configuration = await billingConfiguration(client);
  const scale = configuration.version === 1 ? 60 : 1;
  if (owner) {
    await client.query("COMMIT");
    return { balance: 0, reserved: 0, available: OWNER_TEST_AVAILABLE_MINUTES * 60,
      unlimited: true, unit_version: 2, financialReady: configuration.active };
  }
  const [balance, holds, promo] = await Promise.all([
    isGuestIdentity(userId) ? readGuestMinutes(userId, client) : getRevenueCatMinutes(userId, configuration, client),
    client.query<{ reserved: string }>(
      `SELECT COALESCE(SUM(minutes-promo_minutes), 0)::text AS reserved
       FROM translation_credit_reservations
       WHERE user_id = $1 AND status = ANY($2::text[]) AND NOT billing_exempt`,
      [userId, [...HOLD_STATUSES]],
    ),
    isGuestIdentity(userId) ? Promise.resolve({ balance: 0, available: 0, grants: [] }) : promoBalance(userId, client),
  ]);
  const paidReserved = Number(holds.rows[0]?.reserved ?? 0);
  const output = { balance: (balance + promo.balance) * scale, paidBalance: balance * scale,
    bonusMinutes: promo.available * scale,
    bonusGrants: promo.grants.map(g => ({ ...g, minutes: g.minutes * scale, remainingMinutes: g.remainingMinutes * scale,
      message: g.id.startsWith("guest-transfer:") ? "Free minutes transferred from your guest trial" : `${formatSeconds(g.minutes * scale)} bonus minutes from the Any Video Translate team` })),
    reserved: (paidReserved + promo.balance - promo.available) * scale,
    available: (Math.max(0, balance - paidReserved) + promo.available) * scale,
    unit_version: 2, financialReady: configuration.active };
  await client.query("COMMIT");
  return output;
  } catch(error) { await client.query("ROLLBACK"); throw error; }
  finally { client.release(); }
}

export async function registerTranslationWorkerGeneration(
  generation: string,
  workerStartedAt: string,
): Promise<void> {
  const normalizedGeneration = generation.trim();
  if (!normalizedGeneration || normalizedGeneration.length > 128 ||
      !/^\d{1,20}$/.test(workerStartedAt)) {
    throw new Error("A valid translation worker generation is required.");
  }

  await withTransaction(async (client) => {
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
      [WORKER_GENERATION_LOCK],
    );
    const active = await client.query<{ generation: string; worker_started_at: string }>(
      `SELECT generation, worker_started_at::text FROM translation_billing_worker
       WHERE worker_name = $1 FOR UPDATE`,
      [WORKER_NAME],
    );
    const currentGeneration = active.rows[0]?.generation;
    const currentStartedAt = active.rows[0]?.worker_started_at;
    if (workerGenerationRequestIsStale(currentStartedAt, workerStartedAt)) return;
    if (!workerGenerationChanged(currentGeneration, normalizedGeneration)) return;

    await client.query(
      `INSERT INTO translation_billing_worker
         (worker_name, generation, worker_started_at, updated_at)
       VALUES ($1, $2, $3::bigint, now())
       ON CONFLICT (worker_name)
       DO UPDATE SET generation = EXCLUDED.generation,
         worker_started_at = EXCLUDED.worker_started_at, updated_at = now()`,
      [WORKER_NAME, normalizedGeneration, workerStartedAt],
    );

    const orphaned = await client.query<{
      user_id: string;
      job_id: string;
      worker_generation: string | null;
      status: ReservationStatus;
    }>(
      `SELECT user_id, job_id, worker_generation, status
       FROM translation_credit_reservations
       WHERE worker_generation IS DISTINCT FROM $1
         AND status IN ('reserved', 'settling', 'settlement_uncertain', 'settlement_applied')
       FOR UPDATE`,
      [normalizedGeneration],
    );
    for (const row of orphaned.rows) {
      const nextStatus = recoverReservationForWorkerGeneration(
        row.status,
        row.worker_generation,
        normalizedGeneration,
      );
      if (nextStatus === row.status) continue;
      await client.query(
        `UPDATE translation_credit_reservations SET status = $3, updated_at = now()
         WHERE job_id = $1 AND user_id = $2 AND status = $4
           AND worker_generation IS DISTINCT FROM $5`,
        [row.job_id, row.user_id, nextStatus, row.status, normalizedGeneration],
      );
    }
  });

  // If the process dies after committing the generation transition, the
  // durable cancel/refund states are still selected by periodic recovery.
  await reconcilePendingCreditOperations();
}

export async function grantStarterMinutes(userId: string, deviceId: string): Promise<{
  granted: boolean;
  balance: number;
}> {
  const prior = await pool.query<{ status: string }>("SELECT status FROM translation_starter_grants WHERE user_id=$1", [userId]);
  if (prior.rows[0]?.status === "granted") return { granted: false, balance: await getRevenueCatMinutes(userId) };
  await assertSecondsBilling();
  const normalizedDeviceId = deviceId.trim();
  if (!normalizedDeviceId || normalizedDeviceId.length > 256) {
    throw new Error("A valid Android device ID is required before starter credits can be granted.");
  }

  return withUserAdvisoryLock(userId, async (userLockClient) => {
    // Commit the unique claim before contacting RevenueCat while retaining the
    // same user lock used by reservation admission and account deletion.
    await withClientTransaction(userLockClient, async (tx) => {
      await ensureAccountNotDeleting(tx, userId);
      await tx.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
        [`translation-device:${normalizedDeviceId}`],
      );
      const existing = await tx.query<{ user_id: string; device_id: string; status: string }>(
        `SELECT user_id, device_id, status FROM translation_starter_grants
         WHERE user_id = $1 OR device_id = $2 FOR UPDATE`,
        [userId, normalizedDeviceId],
      );
      if (existing.rows.some((row) => row.user_id !== userId)) {
        throw new Error("Starter credits have already been claimed on this device.");
      }
      const accountClaim = existing.rows.find((row) => row.user_id === userId);
      if (!accountClaim) {
        await tx.query(
          `INSERT INTO translation_starter_grants (user_id, device_id, status, granted_minutes)
           VALUES ($1, $2, 'pending', $3)`,
          [userId, normalizedDeviceId, await welcomeMinutes(tx)],
        );
      }
    });

    return withStarterOperationLock(userLockClient, userId, async (client) => {
      const claim = await client.query<{ granted_minutes: number }>(
        "SELECT granted_minutes FROM translation_starter_grants WHERE user_id=$1", [userId]);
      const amount = claim.rows[0]?.granted_minutes;
      if (amount === undefined) throw new Error("Starter claim is unavailable.");
      const granted = await applyClaimedStarterGrant(
        async () => {
          const result = await client.query<{ status: string }>(
            `SELECT status FROM translation_starter_grants WHERE user_id = $1`,
            [userId],
          );
          const status = result.rows[0]?.status;
          if (!status) throw new Error("Starter credits have already been claimed on this account.");
          return status === "granted" ? "granted" : status === "uncertain" ? "uncertain" : "pending";
        },
        () => amount > 0 ? adjustRevenueCatMinutes(userId, amount, `starter-minutes:${userId}`) : Promise.resolve(),
        () => withClientTransaction(client, async (tx) => {
          await tx.query(
            `UPDATE translation_starter_grants SET status = 'uncertain', updated_at = now()
             WHERE user_id = $1 AND status <> 'granted'`,
            [userId],
          );
        }),
        () => withClientTransaction(client, async (tx) => {
          await tx.query(
            `UPDATE translation_starter_grants SET status = 'granted', updated_at = now()
             WHERE user_id = $1`,
            [userId],
          );
        }),
      );
      return {
        granted,
        balance: await getRevenueCatMinutes(userId),
      };
    });
  });
}

async function withStarterOperationLock<T>(
  client: PoolClient,
  userId: string,
  callback: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const key = `translation-starter-operation:${userId}`;
  try {
    await client.query("SELECT pg_advisory_lock(hashtextextended($1, 0))", [key]);
    return await callback(client);
  } finally {
    await client.query("SELECT pg_advisory_unlock(hashtextextended($1, 0))", [key]);
  }
}

export async function reserveMinutes(
  userId: string,
  jobId: string,
  minutes: number,
  workerGeneration?: string,
  correctionParent?: string,
): Promise<void> {
  await assertSecondsBilling();
  if (!Number.isSafeInteger(minutes) || minutes < 1 || minutes > 10000) {
    throw new Error("The requested translation duration is invalid.");
  }
  let billingExempt = !isGuestIdentity(userId) && await hasOwnerTestingAccess(userId);
  await withTransaction(async (client) => {
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
      [accountAdvisoryKey(userId)],
    );
    await ensureAccountNotDeleting(client, userId);
    let reservationGeneration: string;
    if (process.env.K_SERVICE) {
      // Cloud Run runs multiple concurrent worker instances; orphan recovery
      // uses per-job lease_expires_at + heartbeat instead of single-worker generation.
      reservationGeneration = workerGeneration?.trim() || "cloud-run";
    } else {
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
        [WORKER_GENERATION_LOCK],
      );
      const activeWorker = await client.query<{ generation: string }>(
        `SELECT generation FROM translation_billing_worker
         WHERE worker_name = $1 FOR UPDATE`,
        [WORKER_NAME],
      );
      const activeGeneration = activeWorker.rows[0]?.generation;
      if (!activeGeneration) {
        const error = new Error("The translation worker has not completed billing registration.");
        Object.assign(error, { statusCode: 503 });
        throw error;
      }
      if (workerGeneration && workerGeneration !== activeGeneration) {
        const error = new Error("This translation worker has been replaced. Please retry the upload.");
        Object.assign(error, { statusCode: 409 });
        throw error;
      }
      reservationGeneration = workerGeneration ?? activeGeneration;
    }
    const prior = await client.query<{
      user_id: string;
      minutes: number;
      status: ReservationStatus;
      worker_generation: string | null;
    }>(
      `SELECT user_id, minutes, status, worker_generation FROM translation_credit_reservations
       WHERE job_id = $1 FOR UPDATE`,
      [jobId],
    );
    if (prior.rows.length) {
      const reservation = prior.rows[0]!;
      if (reservation.user_id !== userId || reservation.minutes !== minutes) {
        throw new Error("A conflicting credit reservation already exists for this translation.");
      }
      if (reservationRetryAllowed(reservation.status) &&
          reservation.worker_generation === reservationGeneration) return;
      const error = new Error(
        reservation.status === "released" || reservation.status === "cancelled"
          ? "This translation was cancelled before its credit hold was reserved."
          : "A credit reservation already exists for this translation.",
      );
      Object.assign(error, { statusCode: 409 });
      throw error;
    }
    if (correctionParent) {
      // Only the authenticated internal worker supplies this parameter.
      // Atomically bind the sole free retry to an owned, unexpired completed
      // parent; a correction child cannot itself authorize another free retry.
      const parent = await client.query<{ state: { stage: string; expires_at: number; minutes: number; correction_of?: string; partial?: boolean }; correction_job_id: string | null }>(
        "SELECT state,correction_job_id FROM translation_web_history WHERE job_id=$1 AND user_id=$2 FOR UPDATE",
        [correctionParent, userId],
      );
      const row = parent.rows[0];
      if (isGuestIdentity(userId) || !row || row.state.stage !== "done" ||
          row.state.expires_at * 1000 <= Date.now() || row.state.correction_of || row.state.partial ||
          row.state.minutes !== minutes || (row.correction_job_id && row.correction_job_id !== jobId)) {
        const error = new Error("The free language correction is unavailable or has already been used.");
        Object.assign(error, { statusCode: 409 }); throw error;
      }
      await client.query("UPDATE translation_web_history SET correction_job_id=$2 WHERE job_id=$1", [correctionParent, jobId]);
      billingExempt = true;
    }
    const [balance, holds] = billingExempt ? [OWNER_TEST_AVAILABLE_MINUTES, { rows: [] }] : await Promise.all([
      isGuestIdentity(userId) ? readGuestMinutes(userId, client) : getRevenueCatMinutes(userId),
      client.query<{ reserved: string }>(
        `SELECT COALESCE(SUM(minutes-promo_minutes), 0)::text AS reserved
         FROM translation_credit_reservations
         WHERE user_id = $1 AND status = ANY($2::text[]) AND NOT billing_exempt`,
        [userId, [...HOLD_STATUSES]],
      ),
    ]);
    const promo = !billingExempt && !isGuestIdentity(userId) ? await promoBalance(userId, client) : { available: 0 };
    const reserved = Number(holds.rows[0]?.reserved ?? 0);
    if (Math.max(0, balance - reserved) + promo.available < minutes) {
      const error = new Error(
        `Not enough minutes: needs ${formatSeconds(minutes)}, you have ${formatSeconds(Math.max(0, balance - reserved) + promo.available)}`,
      );
      Object.assign(error, { statusCode: 402 });
      throw error;
    }
    await client.query(
      `INSERT INTO translation_credit_reservations
         (job_id, user_id, minutes, status, worker_generation, billing_exempt, lease_expires_at)
       VALUES ($1, $2, $3, 'reserved', $4, $5, now() + ($6 * interval '1 second'))`,
      [jobId, userId, minutes, reservationGeneration, billingExempt, RESERVATION_QUEUED_LEASE_SEC],
    );
    if (promo.available > 0) {
      const allocated = await allocatePromo(userId, jobId, minutes, client);
      await client.query("UPDATE translation_credit_reservations SET promo_minutes=$2 WHERE job_id=$1",
        [jobId, allocated]);
    }
  });
}

/** Processing is beginning. Turns the long queued lease into the short running
 * lease. Refused when the queued lease lapsed, so no work is done for free. */
export async function startReservation(
  userId: string,
  jobId: string,
  workerGeneration: string,
): Promise<{ started: boolean; status: ReservationStatus; reason?: "inactive_status" | "lease_expired" | "already_started" }> {
  return withTransaction(async (client) => {
    const result = await client.query<{
      user_id: string; status: ReservationStatus; worker_generation: string | null;
      started: boolean; lease_expired: boolean;
    }>(
      `SELECT user_id, status, worker_generation, job_started_at IS NOT NULL AS started,
              (lease_expires_at IS NOT NULL AND lease_expires_at <= now()) AS lease_expired
       FROM translation_credit_reservations WHERE job_id = $1 FOR UPDATE`,
      [jobId],
    );
    const row = result.rows[0];
    if (!row || row.user_id !== userId) {
      throw Object.assign(new Error("No matching credit reservation exists for this translation."), { statusCode: 404 });
    }
    if (row.status !== "reserved") return { started: false, status: row.status, reason: "inactive_status" as const };
    if (row.lease_expired) return { started: false, status: row.status, reason: "lease_expired" as const };
    if (row.started) {
      // A retried request from the same process is fine; a second delivery is not.
      return row.worker_generation === workerGeneration
        ? { started: true, status: row.status }
        : { started: false, status: row.status, reason: "already_started" as const };
    }
    await client.query(
      `UPDATE translation_credit_reservations
       SET job_started_at = now(), worker_generation = $2,
           lease_expires_at = now() + ($3 * interval '1 second'), updated_at = now()
       WHERE job_id = $1 AND status = 'reserved'`,
      [jobId, workerGeneration, RESERVATION_LEASE_SEC],
    );
    return { started: true, status: row.status };
  });
}

export async function renewReservationLease(
  userId: string,
  jobId: string,
): Promise<{
  renewed: boolean;
  status: ReservationStatus;
  leaseExpiresAt?: string;
  reason?: "finished" | "inactive_status" | "lease_expired" | "max_lifetime_reached";
}> {
  return withTransaction(async (client) => {
    const result = await client.query<{
      user_id: string;
      status: ReservationStatus;
      lease_expired: boolean;
      cap_reached: boolean;
    }>(
      `SELECT user_id, status,
              (lease_expires_at IS NOT NULL AND lease_expires_at <= now()) AS lease_expired,
              (coalesce(job_started_at, created_at) + ($2 * interval '1 second') <= now()) AS cap_reached
       FROM translation_credit_reservations
       WHERE job_id = $1 FOR UPDATE`,
      [jobId, RESERVATION_MAX_LEASE_LIFETIME_SEC],
    );
    const row = result.rows[0];
    if (!row || row.user_id !== userId) {
      const error = new Error("No matching credit reservation exists for this translation.");
      Object.assign(error, { statusCode: 404 });
      throw error;
    }
    // A heartbeat that lands after a successful debit is not a failure.
    if (row.status === "settled") return { renewed: false, status: row.status, reason: "finished" as const };
    if (!["reserved", "settling", "settlement_uncertain", "settlement_applied"].includes(row.status)) {
      return { renewed: false, status: row.status, reason: "inactive_status" as const };
    }
    if (row.lease_expired) {
      return { renewed: false, status: row.status, reason: "lease_expired" as const };
    }
    if (row.cap_reached) {
      return { renewed: false, status: row.status, reason: "max_lifetime_reached" as const };
    }
    const updated = await client.query<{ lease_expires_at: Date | string }>(
      `UPDATE translation_credit_reservations
       SET lease_expires_at = LEAST(
             now() + ($3 * interval '1 second'),
             coalesce(job_started_at, created_at) + ($4 * interval '1 second')
           ),
           updated_at = now()
       WHERE job_id = $1 AND user_id = $2
       RETURNING lease_expires_at`,
      [jobId, userId, RESERVATION_LEASE_SEC, RESERVATION_MAX_LEASE_LIFETIME_SEC],
    );
    const nextExpiry = updated.rows[0]?.lease_expires_at;
    return {
      renewed: true,
      status: row.status,
      leaseExpiresAt: nextExpiry instanceof Date ? nextExpiry.toISOString() : String(nextExpiry ?? ""),
    };
  });
}

export async function settleMinutes(
  userId: string,
  jobId: string,
  acknowledge = true,
): Promise<BillingState> {
  await assertSecondsBilling();
  await withTransaction(async (client) => {
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
      [accountAdvisoryKey(userId)],
    );
    const reservation = await readReservationForUpdate(client, userId, jobId);
    if (reservation.status === "reserved") {
      if (reservation.lease_expired) {
        // Lease already lapsed: release atomically and reject late settlement.
        await client.query(
          `UPDATE translation_credit_reservations SET status = 'released', lease_lapsed_at = now(), updated_at = now()
           WHERE job_id = $1 AND user_id = $2 AND status = 'reserved'
             AND lease_expires_at IS NOT NULL AND lease_expires_at <= now()`,
          [jobId, userId],
        );
        return;
      }
      await client.query(
        `UPDATE translation_credit_reservations SET status = 'settling', updated_at = now()
         WHERE job_id = $1 AND user_id = $2 AND status = 'reserved'
           AND (lease_expires_at IS NULL OR lease_expires_at > now())`,
        [jobId, userId],
      );
    } else if (
      reservation.status === "released" ||
      reservation.status === "cancelled" ||
      reservation.status === "cancel_requested" ||
      reservation.status === "refund_pending"
    ) {
      return;
    }
  });
  const state = await withOperationLock(userId, jobId, (client) =>
    reconcileReservationLocked(client, userId, jobId),
  );
  // Direct billing callers retain the original idempotent "settle" contract.
  // The worker uses acknowledge=false for the durable debit/ack handshake.
  return acknowledge && state === "settlement_applied"
    ? acknowledgeSettlement(userId, jobId)
    : state;
}

/** Read-only estimate: never resize, debit or release a reservation. */
export async function previewPartialMinutes(userId: string, jobId: string, minutes: number) {
  if (!Number.isSafeInteger(minutes) || minutes < 0) throw new Error("Invalid completed minutes.");
  const result = await pool.query<{
    minutes: number; partial_original_minutes: number | null;
    billing_exempt: boolean; status: ReservationStatus;
  }>(`SELECT minutes,partial_original_minutes,billing_exempt,status
      FROM translation_credit_reservations WHERE job_id=$1 AND user_id=$2`, [jobId, userId]);
  const row = result.rows[0];
  if (!row) throw new Error("No matching credit reservation.");
  const original = row.partial_original_minutes ?? row.minutes;
  const consumed = row.status === "released" || row.status === "cancelled" ? 0
    : row.partial_original_minutes != null || row.status !== "reserved" ? row.minutes : Math.min(minutes, original);
  return {
    consumedMinutes: row.billing_exempt ? 0 : consumed,
    releasedMinutes: row.billing_exempt ? 0 : original - consumed,
    billingExempt: row.billing_exempt,
  };
}

/** Finalize a saved prefix, never a progress estimate. Its amount is immutable
 * across lost responses/retries and uses the existing debit/ack handshake. */
export async function settlePartialMinutes(userId: string, jobId: string, minutes: number) {
  await assertSecondsBilling();
  if (!Number.isSafeInteger(minutes) || minutes < 0) throw new Error("Invalid completed minutes.");
  await withTransaction(async client => {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
      [accountAdvisoryKey(userId)]);
    const result = await client.query<{
      user_id: string; minutes: number; status: ReservationStatus;
      partial_original_minutes: number | null; promo_debited: boolean;
      lease_expired: boolean;
    }>("SELECT user_id,minutes,status,partial_original_minutes,promo_debited,(lease_expires_at IS NOT NULL AND lease_expires_at <= now()) AS lease_expired FROM translation_credit_reservations WHERE job_id=$1 FOR UPDATE", [jobId]);
    const row = result.rows[0];
    if (!row || row.user_id !== userId) throw new Error("No matching credit reservation.");
    if (row.status === "cancelled" || row.status === "released" || row.status === "cancel_requested" || row.status === "refund_pending") return;
    if (row.status === "reserved" && row.lease_expired) {
      await client.query(
        `UPDATE translation_credit_reservations SET status = 'released', lease_lapsed_at = now(), updated_at = now()
         WHERE job_id = $1 AND user_id = $2 AND status = 'reserved'
           AND lease_expires_at IS NOT NULL AND lease_expires_at <= now()`,
        [jobId, userId],
      );
      return;
    }
    if (row.partial_original_minutes != null) {
      if (row.minutes !== minutes) throw new Error("Completed amount was already finalized.");
      return;
    }
    if (minutes > row.minutes) throw new Error("Completed amount exceeds the confirmed price.");
    if (row.status !== "reserved") {
      // Stop racing a fully rendered/settled result cannot reduce or replay it.
      if (minutes !== row.minutes) throw new Error("Settlement has already started.");
      await client.query("UPDATE translation_credit_reservations SET partial_original_minutes=minutes WHERE job_id=$1", [jobId]);
      return;
    }
    if (row.promo_debited) throw new Error("Consumed promotional credits cannot be resized.");
    const allocations = await client.query<{ grant_id: string; minutes: number }>(
      `SELECT a.grant_id,a.minutes FROM translation_promo_allocations a
       JOIN translation_promo_grants g ON g.id=a.grant_id WHERE a.job_id=$1
       ORDER BY g.expires_at,g.id FOR UPDATE OF a`, [jobId]);
    let left = minutes, promo = 0;
    for (const allocation of allocations.rows) {
      const used = Math.min(left, allocation.minutes);
      if (used) await client.query("UPDATE translation_promo_allocations SET minutes=$3 WHERE job_id=$1 AND grant_id=$2", [jobId, allocation.grant_id, used]);
      else await client.query("DELETE FROM translation_promo_allocations WHERE job_id=$1 AND grant_id=$2", [jobId, allocation.grant_id]);
      left -= used; promo += used;
    }
    await client.query(
      `UPDATE translation_credit_reservations
       SET partial_original_minutes=minutes,minutes=$2,promo_minutes=$3,updated_at=now()
       WHERE job_id=$1`, [jobId, minutes, promo]);
  });
  const state = minutes === 0
    ? await releaseMinutes(userId, jobId)
    : await settleMinutes(userId, jobId, false);
  const result = await pool.query<{
    minutes: number; partial_original_minutes: number | null; billing_exempt: boolean;
  }>("SELECT minutes,partial_original_minutes,billing_exempt FROM translation_credit_reservations WHERE job_id=$1 AND user_id=$2", [jobId, userId]);
  const row = result.rows[0]!;
  return { state, consumedMinutes: row.billing_exempt || state === "cancelled" ? 0 : row.minutes,
    releasedMinutes: row.billing_exempt ? 0 : (row.partial_original_minutes ?? row.minutes) - (state === "cancelled" ? 0 : row.minutes) };
}

async function readReservationForUpdate(client: PoolClient, userId: string, jobId: string) {
  const result = await client.query<{
    user_id: string;
    minutes: number;
    status: ReservationStatus;
    lease_expired: boolean;
  }>(
    `SELECT user_id, minutes, status,
            (lease_expires_at IS NOT NULL AND lease_expires_at <= now()) AS lease_expired
     FROM translation_credit_reservations
     WHERE job_id = $1 FOR UPDATE`,
    [jobId],
  );
  const row = result.rows[0];
  if (!row || row.user_id !== userId) {
    throw new Error("No matching credit reservation exists for this translation.");
  }
  return row;
}

export async function acknowledgeSettlement(userId: string, jobId: string): Promise<BillingState> {
  return withOperationLock(userId, jobId, async (client) => {
    await withClientTransaction(client, async (tx) => {
      await tx.query(
        `UPDATE translation_credit_reservations SET status = 'settled', updated_at = now()
         WHERE job_id = $1 AND user_id = $2 AND status = 'settlement_applied'`,
        [jobId, userId],
      );
    });
    const reservation = await readReservation(client, userId, jobId);
    if (reservation.status === "settled") return "settled";
    if (reservation.status === "cancelled" || reservation.status === "released" ||
        reservation.status === "refund_pending" || reservation.status === "cancel_requested") {
      return reconcileReservationLocked(client, userId, jobId);
    }
    return "pending";
  });
}

export async function releaseMinutes(
  userId: string,
  jobId: string,
  workerGeneration?: string,
  systemFailure = false,
): Promise<BillingState> {
  await withTransaction(async (client) => {
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
      [accountAdvisoryKey(userId)],
    );
    const result = await client.query<{ user_id: string; status: ReservationStatus }>(
      `SELECT user_id, status FROM translation_credit_reservations
       WHERE job_id = $1 FOR UPDATE`,
      [jobId],
    );
    const current = result.rows[0];
    if (!current) {
      // Tombstone blocks a retrying reserve from reviving a cancelled job.
      await client.query(
        `INSERT INTO translation_credit_reservations
           (job_id, user_id, minutes, status, worker_generation)
         VALUES ($1, $2, 0, $3, $4)`,
        [jobId, userId, releaseTargetStatus(undefined), workerGeneration ?? null],
      );
      return;
    }
    if (current.user_id !== userId) throw new Error("The translation credit reservation belongs to another user.");
    if (systemFailure) {
      await client.query(`UPDATE translation_credit_reservations SET system_failure_refund=true,
        updated_at=now() WHERE job_id=$1 AND user_id=$2`, [jobId,userId]);
      logger.warn({jobId}, "Full system-failure refund requested through the translation ledger");
    }
    const nextStatus = systemFailure && current.status === "settled"
      ? "refund_pending" : releaseTargetStatus(current.status);
    if (nextStatus !== current.status) {
      await client.query(
        `UPDATE translation_credit_reservations SET status = $3, updated_at = now()
         WHERE job_id = $1 AND user_id = $2 AND status = $4`,
        [jobId, userId, nextStatus, current.status],
      );
    }
  });
  return withOperationLock(userId, jobId, (client) =>
    reconcileReservationLocked(client, userId, jobId),
  );
}

export async function reconcilePendingCreditOperations(): Promise<{ expired: number }> {
  let lapsed = 0;
  // Multi-instance Cloud Run orphan recovery: expire reservations whose lease lapsed
  // (5-minute lease renewed every 60s, hard-capped at 35 minutes from created_at).
  const expired = await pool.query<{ user_id: string; job_id: string }>(
    `SELECT user_id, job_id FROM translation_credit_reservations
     WHERE lease_expires_at IS NOT NULL
       AND lease_expires_at <= now()
       AND status IN ('reserved', 'settling', 'settlement_uncertain', 'settlement_applied')`,
  );
  for (const row of expired.rows) {
    try {
      await withOperationLock(row.user_id, row.job_id, async (client) => {
        await withClientTransaction(client, async (tx) => {
          const current = await readReservationForUpdate(tx, row.user_id, row.job_id);
          if (!current.lease_expired) return;
          if (
            current.status !== "reserved" &&
            current.status !== "settling" &&
            current.status !== "settlement_uncertain" &&
            current.status !== "settlement_applied"
          ) {
            return;
          }
          const nextStatus = startupRecoveryTarget(current.status);
          if (nextStatus === current.status) return;
          await tx.query(
            `UPDATE translation_credit_reservations SET status = $3, lease_lapsed_at = now(), updated_at = now()
             WHERE job_id = $1 AND user_id = $2 AND status = $4
               AND lease_expires_at IS NOT NULL AND lease_expires_at <= now()`,
            [row.job_id, row.user_id, nextStatus, current.status],
          );
          // Signed-in and guest history must not keep showing a live job.
          await tx.query(
            `UPDATE translation_web_history
             SET state = state || jsonb_build_object('stage', 'failed', 'error', $3::text), updated_at = now()
             WHERE job_id = $1 AND user_id = $2
               AND coalesce(state->>'stage', '') NOT IN ('done', 'failed', 'removed')`,
            [row.job_id, row.user_id, LEASE_LAPSED_MESSAGE],
          );
          lapsed += 1;
          logger.warn(
            { jobId: row.job_id, fromStatus: current.status, toStatus: nextStatus },
            "Expired translation reservation lease; transitioning to orphan recovery",
          );
        });
        await reconcileReservationLocked(client, row.user_id, row.job_id);
      });
    } catch (error) {
      logger.warn({ error, jobId: row.job_id }, "Could not expire an abandoned translation lease");
    }
  }

  const pending = await pool.query<{ user_id: string; job_id: string }>(
    `SELECT user_id, job_id FROM translation_credit_reservations
     WHERE status IN ('settlement_uncertain', 'cancel_requested', 'refund_pending')`,
  );
  for (const row of pending.rows) {
    try {
      await withOperationLock(row.user_id, row.job_id, (client) =>
        reconcileReservationLocked(client, row.user_id, row.job_id),
      );
    } catch (error) {
      logger.warn({ error, jobId: row.job_id }, "Could not reconcile an abandoned translation credit operation");
    }
  }

  const pendingStarter = await pool.query<{ user_id: string }>(
    `SELECT user_id FROM translation_starter_grants WHERE status IN ('pending', 'uncertain')`,
  );
  for (const row of pendingStarter.rows) {
    try {
      await withUserAdvisoryLock(row.user_id, async (userLockClient) => {
        const deletion = await userLockClient.query(
          "SELECT 1 FROM account_deletion_state WHERE user_id = $1",
          [row.user_id],
        );
        if (deletion.rows.length) return;
        await withStarterOperationLock(userLockClient, row.user_id, async (client) => {
          const claim = await client.query<{ status: string; granted_minutes: number }>(
            "SELECT status,granted_minutes FROM translation_starter_grants WHERE user_id = $1",
            [row.user_id],
          );
          await applyClaimedStarterGrant(
            async () => {
              const status = claim.rows[0]?.status;
              if (!status) throw new Error("Starter claim disappeared during reconciliation.");
              return status === "granted" ? "granted" : status === "uncertain" ? "uncertain" : "pending";
            },
            () => claim.rows[0].granted_minutes > 0
              ? adjustRevenueCatMinutes(row.user_id, claim.rows[0].granted_minutes, `starter-minutes:${row.user_id}`)
              : Promise.resolve(),
            () => withClientTransaction(client, async (tx) => {
              await tx.query(
                `UPDATE translation_starter_grants SET status = 'uncertain', updated_at = now()
                 WHERE user_id = $1 AND status <> 'granted'`,
                [row.user_id],
              );
            }),
            () => withClientTransaction(client, async (tx) => {
              await tx.query(
                `UPDATE translation_starter_grants SET status = 'granted', updated_at = now()
                 WHERE user_id = $1`,
                [row.user_id],
              );
            }),
          );
        });
      });
    } catch (error) {
      logger.warn({ error, userId: row.user_id }, "Could not reconcile a pending starter-credit grant");
    }
  }
  return { expired: lapsed };
}

// Compatibility alias: API-only restarts must never infer that the worker
// died. Worker-generation registration owns abandonment detection.
export async function reconcileAbandonedCredits(): Promise<void> {
  await reconcilePendingCreditOperations();
}