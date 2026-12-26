import { createHmac, timingSafeEqual } from "node:crypto";
import { pool } from "@workspace/db";
import { accountAdvisoryKey } from "./account-state";
import { isGuestIdentity } from "./guest-access";
import { buildWorkerUrl, workerFetch } from "./worker-client";
import { LAPSED_RETURNED_MESSAGE } from "./lapsed-job";

export type WebJob = {
  billing_released?: boolean; billing_checked?: boolean; support_reference?: string;
  billing_refunded?: boolean; media_available?: boolean; confirmed_multiplier?: number;
  consumed_minutes?: number | null;
  job_id: string; filename: string; stage: string; progress: number;
  target_lang: string; source_lang: string; detected_language: string | null;
  created_at: number; expires_at: number | null; duration_sec: number; minutes: number;
  error: string | null; transcript: { start: number; end: number; text: string; original: string }[];
  correction_used: boolean; watched: boolean; rating?: string | null;
  providers_used?: string[];
  voice_provider?: string | null;
  add_subtitles?: boolean;
  subtitles_only?: boolean;
  subtitle_language?: string | null;
};
export function workerHeaders(userId: string) {
  const secret = process.env.SESSION_SECRET;
  if (!secret) throw new Error("Translation gateway is unavailable");
  return {
    "x-translation-user-id": userId,
    "x-translation-proxy-auth": createHmac("sha256", secret)
      .update("any-video-translate-internal-gateway-v1").digest("hex"),
  };
}
export function workerUrl(path: string) {
  return buildWorkerUrl(path);
}
export async function saveWebJob(userId: string, generation: string, state: WebJob) {
  if (isGuestIdentity(userId)) return;
  if (!/^[a-f0-9]{32}$/.test(state.job_id) || !Number.isFinite(state.progress) ||
      typeof state.stage !== "string" || typeof state.filename !== "string") {
    throw new Error("Invalid translation history state");
  }
  if (state.stage === "removed" || state.media_available === false) state = { ...state, transcript: [] };
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // Use the same admission lock as account deletion: a late progress callback
    // must not recreate speech/history after confirmed account cleanup.
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [accountAdvisoryKey(userId)]);
    const deletion = await client.query("SELECT 1 FROM account_deletion_state WHERE user_id=$1", [userId]);
    if (deletion.rows.length) { await client.query("COMMIT"); return; }
    await client.query(
    `INSERT INTO translation_web_history(job_id,user_id,state,worker_generation)
     VALUES ($1,$2,$3::jsonb,$4)
     ON CONFLICT(job_id) DO UPDATE SET
       state = CASE
          WHEN translation_web_history.state->>'stage' = 'failed'
            AND EXCLUDED.state->>'stage' = 'failed'
            AND EXCLUDED.state->>'media_available' = 'false'
            THEN translation_web_history.state || '{"transcript":[],"media_available":false}'::jsonb
         WHEN translation_web_history.state->>'stage' = 'removed' THEN translation_web_history.state
         WHEN translation_web_history.state->>'stage' IN ('done','failed') AND EXCLUDED.state->>'stage' <> 'removed'
           THEN translation_web_history.state
         WHEN EXCLUDED.state->>'stage' NOT IN ('done','failed','removed')
           AND (EXCLUDED.state->>'progress')::numeric < (translation_web_history.state->>'progress')::numeric
           THEN translation_web_history.state
         ELSE EXCLUDED.state END,
       updated_at = now()
     WHERE translation_web_history.user_id = EXCLUDED.user_id`,
    [state.job_id, userId, JSON.stringify(state), generation],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK"); throw error;
  } finally { client.release(); }
}
type HistoryRow = {
  state: WebJob; watched: boolean; rating: string | null; correction_job_id: string | null;
  billing_released?: boolean; billing_checked?: boolean; billing_refunded?: boolean;
  charged_seconds?: number | null; lease_lapsed?: boolean;
};
function hydrate(row: HistoryRow): WebJob {
  const job = { ...row.state, watched: row.watched, rating: row.rating,
    correction_used: Boolean(row.correction_job_id) || Boolean(row.state.correction_used) };
  // Older cleanup changed failures to "removed"; retain their outcome, not media.
  if (job.stage === "removed" && job.error) job.stage = "failed";
  if (job.stage === "failed") {
    job.billing_released = row.billing_released === true;
    job.billing_checked = row.billing_checked === true;
    job.billing_refunded = row.billing_refunded === true;
    if (typeof row.charged_seconds === "number") job.consumed_minutes = row.charged_seconds;
    job.support_reference = `AVT-${job.job_id.slice(0,8).toUpperCase()}`;
    job.error = row.lease_lapsed && (job.billing_released || job.billing_refunded)
      ? LAPSED_RETURNED_MESSAGE
      : job.billing_refunded
      ? "This translation didn’t finish. Your payment minutes were refunded."
      : job.billing_released
      ? "Something went wrong on our side. You weren’t charged."
      : "Something went wrong on our side. We’re checking your minutes.";
  }
  if (job.expires_at && job.expires_at * 1000 <= Date.now()) {
    job.media_available = false;
    job.transcript = [];
    if (job.stage !== "failed") job.stage = "removed";
  }
  return job;
}
export async function readWebJob(userId: string, jobId: string) {
  const result = await pool.query<HistoryRow>(
    `SELECT h.state,h.watched,h.rating,h.correction_job_id,
      (r.status IN ('released','cancelled','settled')) AS billing_checked,
      (coalesce(r.refunded_paid_minutes,0)>0) AS billing_refunded,
      r.lease_lapsed_at IS NOT NULL AS lease_lapsed,
      CASE WHEN r.status='settled' THEN r.minutes
        WHEN r.status IN ('released','cancelled') THEN CASE WHEN r.promo_debited THEN r.promo_minutes ELSE 0 END
        ELSE NULL END AS charged_seconds,
      (r.status IN ('released','cancelled') AND NOT r.promo_debited AND coalesce(r.refunded_paid_minutes,0)=0) AS billing_released
     FROM translation_web_history h LEFT JOIN translation_credit_reservations r ON r.job_id=h.job_id AND r.user_id=h.user_id
     WHERE h.user_id=$1 AND h.job_id=$2`,
    [userId, jobId],
  );
  return result.rows[0] ? hydrate(result.rows[0]) : null;
}
export async function listWebJobs(userId: string) {
  const result = await pool.query<HistoryRow>(
    `SELECT h.state,h.watched,h.rating,h.correction_job_id,
      (r.status IN ('released','cancelled','settled')) AS billing_checked,
      (coalesce(r.refunded_paid_minutes,0)>0) AS billing_refunded,
      r.lease_lapsed_at IS NOT NULL AS lease_lapsed,
      CASE WHEN r.status='settled' THEN r.minutes
        WHEN r.status IN ('released','cancelled') THEN CASE WHEN r.promo_debited THEN r.promo_minutes ELSE 0 END
        ELSE NULL END AS charged_seconds,
      (r.status IN ('released','cancelled') AND NOT r.promo_debited AND coalesce(r.refunded_paid_minutes,0)=0) AS billing_released
     FROM translation_web_history h LEFT JOIN translation_credit_reservations r ON r.job_id=h.job_id AND r.user_id=h.user_id
     WHERE h.user_id=$1 ORDER BY h.created_at DESC`,
    [userId],
  );
  return result.rows.map(hydrate);
}
export async function refreshWebJob(userId: string, jobId: string) {
  let job = await readWebJob(userId, jobId);
  // An expired lease is final, and the worker that ran the job is gone.
  if (job?.stage === "failed" && job.error === LAPSED_RETURNED_MESSAGE) return job;
  const response = await workerFetch(`/jobs/${jobId}`, {
    headers: workerHeaders(userId), signal: AbortSignal.timeout(4000),
  });
  if (response.ok) {
    const state = await response.json() as WebJob;
    await saveWebJob(userId, "live", state);
    job = await readWebJob(userId, jobId);
  } else if (response.status === 404 && job) {
    const stage = job.stage === "failed" ? "failed" : "removed";
    await saveWebJob(userId, "live", { ...job, stage, transcript: [], media_available: false });
    job = { ...job, stage, transcript: [], media_available: false };
  } else if (response.status !== 404) throw new Error("Translation status is temporarily unavailable");
  return job;
}

type Ticket = { userId: string; jobId: string; kind: string; expires: number };
export function signMediaTicket(ticket: Ticket) {
  const payload = Buffer.from(JSON.stringify(ticket)).toString("base64url");
  return `${payload}.${createHmac("sha256", process.env.SESSION_SECRET!).update(payload).digest("base64url")}`;
}
export function verifyMediaTicket(value: unknown): Ticket | null {
  if (typeof value !== "string" || value.length > 4096 || !process.env.SESSION_SECRET) return null;
  try {
    const [payload, signature, extra] = value.split(".");
    if (!payload || !signature || extra) return null;
    const expected = createHmac("sha256", process.env.SESSION_SECRET).update(payload).digest();
    const actual = Buffer.from(signature, "base64url");
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
    const ticket = JSON.parse(Buffer.from(payload, "base64url").toString()) as Ticket;
    if (typeof ticket.userId !== "string" || !/^[a-f0-9]{32}$/.test(ticket.jobId) ||
        !["result", "original", "captions", "subtitles", "text", "download", "preview", "original-preview"].includes(ticket.kind) || !Number.isFinite(ticket.expires) ||
        ticket.expires * 1000 <= Date.now()) return null;
    return ticket;
  } catch { return null; }
}
