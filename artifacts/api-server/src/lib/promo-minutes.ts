import { pool } from "@workspace/db";

type QueryClient = { query<T = any>(sql: string, values?: any[]): Promise<{ rows: T[] }> };
export async function welcomeMinutes(client: QueryClient = pool): Promise<number> {
  const result = await client.query<{ welcome_minutes: number }>(
    "SELECT welcome_minutes FROM translation_credit_settings WHERE id=1");
  if (!result.rows.length) throw new Error("Welcome minutes are not configured.");
  return result.rows[0].welcome_minutes;
}

export async function promoBalance(userId: string, client: QueryClient = pool) {
  const result = await client.query<{ id: string; minutes: number; remaining_minutes: number; expires_at: Date | null; held: string }>(`
    SELECT g.id,g.minutes,g.remaining_minutes,g.expires_at,
      coalesce((SELECT sum(a.minutes) FROM translation_promo_allocations a
        JOIN translation_credit_reservations r ON r.job_id=a.job_id
        WHERE a.grant_id=g.id AND NOT r.promo_debited
        AND r.status IN ('reserved','settling','settlement_uncertain','cancel_requested')),0)::text AS held
    FROM translation_promo_grants g WHERE g.user_id=$1 AND (g.expires_at IS NULL OR g.expires_at>now())
      AND g.remaining_minutes>0 ORDER BY g.expires_at,g.id`, [userId]);
  const grants = result.rows.map(g => ({
    id: g.id, minutes: g.minutes, remainingMinutes: g.remaining_minutes,
    expiresAt: g.expires_at?.toISOString() ?? null,
    message: g.id.startsWith("guest-transfer:") ? "Free minutes transferred from your guest trial" : `${g.minutes} bonus minutes from the Any Video Translate team`,
  }));
  return {
    balance: result.rows.reduce((sum,g) => sum+g.remaining_minutes,0),
    available: result.rows.reduce((sum,g) => sum+Math.max(0,g.remaining_minutes-Number(g.held)),0),
    grants,
    rows: result.rows,
  };
}

/** Called under the account admission lock, inside the reservation transaction. */
export async function allocatePromo(userId: string, jobId: string, minutes: number, client: QueryClient) {
  const promo = await promoBalance(userId,client);
  let left = minutes;
  for (const grant of promo.rows) {
    const amount = Math.min(left, Math.max(0,grant.remaining_minutes-Number(grant.held)));
    if (amount) await client.query(
      "INSERT INTO translation_promo_allocations(job_id,grant_id,minutes) VALUES($1,$2,$3)",
      [jobId,grant.id,amount]);
    left -= amount;
    if (!left) break;
  }
  return minutes-left;
}

/** Atomic/idempotent local debit. Never restore consumed promotional minutes. */
export async function debitPromo(userId: string, jobId: string, client: QueryClient) {
  const claim = await client.query(`UPDATE translation_credit_reservations SET promo_debited=true
    WHERE job_id=$1 AND user_id=$2 AND NOT promo_debited RETURNING job_id`, [jobId,userId]);
  if (!claim.rows.length) return;
  await client.query(`UPDATE translation_promo_grants g SET remaining_minutes=g.remaining_minutes-a.minutes
    FROM translation_promo_allocations a WHERE a.job_id=$1 AND a.grant_id=g.id`, [jobId]);
}

/** Only a durable system-failure request may restore consumed promo seconds.
 * Original allocations/expiry remain unchanged; ordinary Cancel never calls this.
 * Must run in the same transaction as the idempotency claim.
 */
export async function refundFailedPromo(userId: string, jobId: string, client: QueryClient) {
  const claim = await client.query<{ promo_minutes: number }>(`
    UPDATE translation_credit_reservations
      SET refunded_promo_minutes=promo_minutes, refunded_at=now(), updated_at=now()
    WHERE job_id=$1 AND user_id=$2 AND system_failure_refund
      AND status IN ('cancelled','released') AND promo_debited
      AND promo_minutes>0 AND refunded_promo_minutes=0 RETURNING promo_minutes`, [jobId,userId]);
  if (!claim.rows.length) return;
  const restored = await client.query<{ minutes: number }>(`
    UPDATE translation_promo_grants g SET remaining_minutes=g.remaining_minutes+a.minutes
      FROM translation_promo_allocations a
      WHERE a.job_id=$1 AND a.grant_id=g.id AND g.user_id=$2
      RETURNING a.minutes`, [jobId,userId]);
  if (restored.rows.reduce((sum, row) => sum + row.minutes, 0) !== claim.rows[0].promo_minutes)
    throw new Error("System refund allocations do not match the ledger.");
}
