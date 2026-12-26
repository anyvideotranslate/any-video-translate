import { pool } from "@workspace/db";

export const LAPSED_RETURNED_MESSAGE = "This translation failed. Your seconds were returned.";
const LAPSED_PENDING_MESSAGE = "This translation failed. We’re returning your seconds.";

/**
 * Status of a job whose lease expired, answered from the database alone. The
 * process that ran it is gone, so asking the worker would only cold-start one
 * (503) or show stale progress. Null for every other job.
 */
export async function lapsedJobStatus(userId: string, jobId: string): Promise<Record<string, unknown> | null> {
  const result = await pool.query<{
    status: string; minutes: number; created: number; refunded: boolean; charged: number;
    state: Record<string, unknown> | null;
  }>(
    `SELECT r.status, r.minutes, extract(epoch FROM r.created_at)::float AS created,
            (coalesce(r.refunded_paid_minutes,0)>0 OR coalesce(r.refunded_promo_minutes,0)>0) AS refunded,
            CASE WHEN r.promo_debited THEN r.promo_minutes ELSE 0 END AS charged, h.state
     FROM translation_credit_reservations r
     LEFT JOIN translation_web_history h ON h.job_id=r.job_id AND h.user_id=r.user_id
     WHERE r.job_id=$1 AND r.lease_lapsed_at IS NOT NULL
       AND (r.user_id=$2 OR r.user_id IN (SELECT guest_id FROM guest_account_transfers WHERE user_id=$2))`,
    [jobId, userId],
  );
  const row = result.rows[0];
  if (!row) return null;
  const returned = row.status === "released" || row.status === "cancelled";
  // Same shape as the worker's status. Guests have no saved history, so the
  // defaults stand in for the upload details.
  return {
    filename: "", audio_only: false, target_lang: "", source_lang: "auto", detected_language: null,
    add_subtitles: false, subtitles_only: false, transcript: [], created_at: row.created,
    total_chunks: 0, translated_chunks: 0, voiced_chunks: 0,
    ...(row.state ?? {}),
    job_id: jobId, stage: "failed", progress: 0, queue_position: null, queue_notice: null,
    minutes: row.minutes, unit_version: 2,
    stop_requested: false, partial: false,
    consumed_minutes: returned ? row.charged : null,
    released_minutes: returned ? row.minutes - row.charged : 0,
    billing_checked: returned,
    billing_released: returned && !row.refunded && row.charged === 0,
    billing_refunded: row.refunded,
    support_reference: `AVT-${jobId.slice(0, 8).toUpperCase()}`,
    error: returned ? LAPSED_RETURNED_MESSAGE : LAPSED_PENDING_MESSAGE,
  };
}
