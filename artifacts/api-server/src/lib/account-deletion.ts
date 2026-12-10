import { pool } from "@workspace/db";
import { createHmac } from "node:crypto";
import { clerkClient } from "@clerk/express";
import { logger } from "./logger";
import { deleteRevenueCatCustomer } from "./revenuecat-credits";
import { accountAdvisoryKey } from "./account-state";

type PoolClient = {
  query<Row = unknown>(sql: string, values?: any[]): Promise<{ rows: Row[]; rowCount?: number | null }>;
  release(): void;
};

const UNFINISHED_RESERVATION_STATUSES = [
  "reserved",
  "settling",
  "settlement_uncertain",
  "settlement_applied",
  "cancel_requested",
  "refund_pending",
];

export class AccountHasUnfinishedJobsError extends Error {}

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

export async function beginAccountDeletion(userId: string): Promise<string> {
  return withTransaction(async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
      accountAdvisoryKey(userId),
    ]);
    const existing = await client.query<{ status: string }>(
      "SELECT status FROM account_deletion_state WHERE user_id = $1 FOR UPDATE",
      [userId],
    );
    if (existing.rows[0]) return existing.rows[0].status;

    const unfinished = await client.query(
      `SELECT 1 FROM translation_credit_reservations
       WHERE user_id = $1 AND status = ANY($2::text[]) LIMIT 1`,
      [userId, UNFINISHED_RESERVATION_STATUSES],
    );
    if (unfinished.rows.length) {
      throw new AccountHasUnfinishedJobsError(
        "Finish or cancel your translations before deleting your account.",
      );
    }
    await client.query(
      `INSERT INTO account_deletion_state (user_id, status)
       VALUES ($1, 'deleting')`,
      [userId],
    );
    return "deleting";
  });
}

function internalGatewaySignature(): string {
  const secret = process.env.SESSION_SECRET;
  if (!secret) throw new Error("The account deletion service is not configured.");
  return createHmac("sha256", secret)
    .update("any-video-translate-internal-gateway-v1")
    .digest("hex");
}

async function purgeTerminalMedia(userId: string): Promise<void> {
  const target = new URL(
    "/internal/account-media-purge",
    process.env.TRANSLATION_BACKEND_URL ?? "http://127.0.0.1:5000",
  );
  const response = await fetch(target, {
    method: "POST",
    signal: AbortSignal.timeout(30_000),
    headers: {
      "Content-Type": "application/json",
      "x-translation-proxy-auth": internalGatewaySignature(),
    },
    body: JSON.stringify({ userId }),
  });
  if (!response.ok) {
    throw new Error(`The media cleanup service returned HTTP ${response.status}.`);
  }
}

function isNotFound(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const candidate = error as { status?: number; statusCode?: number };
  return candidate.status === 404 || candidate.statusCode === 404;
}

async function deleteClerkUser(userId: string): Promise<void> {
  try {
    await clerkClient.users.deleteUser(userId);
  } catch (error) {
    if (!isNotFound(error)) throw error;
  }
}

async function advanceDeletion(
  client: PoolClient,
  userId: string,
  status: string,
): Promise<void> {
  const next = status === "deleting"
    ? "media_purged"
    : status === "media_purged"
      ? "revenuecat_deleted"
      : status === "revenuecat_deleted"
        ? "clerk_deleted"
        : status === "clerk_deleted" ? "deleted" : null;
  if (!next) return;
  await client.query(
    `UPDATE account_deletion_state
     SET status = $2::text, updated_at = now(),
         deleted_at = CASE WHEN $2::text = 'deleted' THEN now() ELSE deleted_at END
     WHERE user_id = $1 AND status = $3`,
    [userId, next, status],
  );
}

export async function continueAccountDeletion(userId: string): Promise<string> {
  const client = await pool.connect();
  const key = accountAdvisoryKey(userId);
  try {
    await client.query("SELECT pg_advisory_lock(hashtextextended($1, 0))", [key]);
    while (true) {
      const result = await client.query<{ status: string }>(
        "SELECT status FROM account_deletion_state WHERE user_id = $1",
        [userId],
      );
      const status = result.rows[0]?.status;
      if (!status || status === "deleted") return status ?? "active";
      if (status === "deleting") {
        await purgeTerminalMedia(userId);
        // Linked guest media remains under its original durable storage key.
        // Purge it too, while retaining the device/transfer tombstone so account
        // deletion cannot recreate the free gift or expose the old Library.
        const guests = await client.query<{ guest_id: string }>(
          "SELECT guest_id FROM guest_account_transfers WHERE user_id=$1", [userId]);
        for (const guest of guests.rows) await purgeTerminalMedia(guest.guest_id);
        // Delete retained speech/history before advancing media cleanup. The
        // deletion admission gate prevents late worker callbacks recreating it.
        await client.query("DELETE FROM translation_web_history WHERE user_id = $1", [userId]);
        await client.query("DELETE FROM minute_history_references WHERE user_id = $1", [userId]);
        await client.query("DELETE FROM translation_feedback WHERE user_id = $1", [userId]);
        await client.query("DELETE FROM feedback_email_settings WHERE user_id = $1", [userId]);
      }
      else if (status === "media_purged") await deleteRevenueCatCustomer(userId);
      else if (status === "revenuecat_deleted") await deleteClerkUser(userId);
      await advanceDeletion(client, userId, status);
    }
  } finally {
    try {
      await client.query("SELECT pg_advisory_unlock(hashtextextended($1, 0))", [key]);
    } finally {
      client.release();
    }
  }
}

export async function retryAccountDeletions(): Promise<void> {
  const pending = await pool.query<{ user_id: string }>(
    `SELECT user_id FROM account_deletion_state
     WHERE status <> 'deleted' ORDER BY updated_at LIMIT 50`,
  );
  for (const row of pending.rows) {
    try {
      await continueAccountDeletion(row.user_id);
    } catch (error) {
      logger.warn({ error }, "A pending account deletion will be retried.");
    }
  }
}