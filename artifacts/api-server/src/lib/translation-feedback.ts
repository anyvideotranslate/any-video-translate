import { pool } from "@workspace/db";
import { accountAdvisoryKey } from "./account-state";
import { workerHeaders, readWebJob, type WebJob } from "./web-translation-history";
import { workerFetch } from "./worker-client";

export const FEEDBACK_REASONS = ["wrong_words", "voice_sounds_off", "wrong_language", "out_of_sync", "other"] as const;
export type Feedback = { rating: "good" | "needs_work"; reason: string | null; comment: string | null };
export function parseFeedback(body: unknown): Feedback {
  if (!body || typeof body !== "object") throw new Error("Choose a valid rating.");
  const { rating, reason, comment } = body as Record<string, unknown>;
  if (rating !== "good" && rating !== "needs_work") throw new Error("Choose a valid rating.");
  if (rating === "needs_work" && !FEEDBACK_REASONS.includes(reason as typeof FEEDBACK_REASONS[number])) {
    throw new Error("Choose what could be improved.");
  }
  if (comment != null && (typeof comment !== "string" || comment.length > 300)) {
    throw new Error("Keep your comment to 300 characters.");
  }
  return { rating, reason: rating === "needs_work" ? String(reason) : null,
    comment: rating === "needs_work" && reason === "other" && typeof comment === "string" ? comment.trim() || null : null };
}
export async function getFeedback(userId: string, jobId: string): Promise<Feedback | null> {
  const result = await pool.query<Feedback>(
    "SELECT rating,reason,comment FROM translation_feedback WHERE user_id=$1 AND job_id=$2", [userId, jobId],
  );
  return result.rows[0] ?? null;
}
export async function saveFeedback(userId: string, jobId: string, feedback: Feedback) {
  if (!/^[a-f0-9]{32}$/.test(jobId)) return false;
  const response = await workerFetch(`/jobs/${jobId}`, {
    headers: workerHeaders(userId), signal: AbortSignal.timeout(4000),
  });
  let job: WebJob | null = null;
  if (response.ok) job = await response.json() as WebJob;
  else if (response.status === 404) job = await readWebJob(userId, jobId);
  else throw new Error("Translation information is temporarily unavailable.");
  if (!job || job.job_id !== jobId || !["done", "removed"].includes(job.stage)) return false;
  if (!Number.isFinite(job.duration_sec) || job.duration_sec <= 0 ||
      typeof job.source_lang !== "string" || typeof job.target_lang !== "string") {
    throw new Error("Translation information is incomplete.");
  }
  const providers = Array.isArray(job.providers_used)
    ? [...new Set(job.providers_used.filter(p => typeof p === "string" && /^[a-z0-9_-]{1,40}$/.test(p)))] : [];
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [accountAdvisoryKey(userId)]);
    const deletion = await client.query("SELECT 1 FROM account_deletion_state WHERE user_id=$1", [userId]);
    if (deletion.rows.length) { await client.query("ROLLBACK"); return false; }
    const stored = await client.query(
      `INSERT INTO translation_feedback
        (job_id,user_id,source_lang,target_lang,detected_language,providers_used,duration_sec,rating,reason,comment)
       VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10)
       ON CONFLICT(job_id) DO UPDATE SET rating=EXCLUDED.rating,reason=EXCLUDED.reason,
         comment=EXCLUDED.comment,updated_at=now()
       WHERE translation_feedback.user_id=EXCLUDED.user_id RETURNING job_id`,
      [jobId, userId, job.source_lang, job.target_lang, job.detected_language,
        JSON.stringify(providers), job.duration_sec, feedback.rating, feedback.reason, feedback.comment],
    );
    if (!stored.rowCount) { await client.query("ROLLBACK"); return false; }
    await client.query("UPDATE translation_web_history SET rating=$3 WHERE user_id=$1 AND job_id=$2", [userId, jobId, feedback.rating]);
    await client.query("COMMIT"); return true;
  } catch (error) {
    await client.query("ROLLBACK"); throw error;
  } finally { client.release(); }
}

export async function feedbackSummary(start?: Date, end?: Date) {
  const values = start && end ? [start.toISOString(), end.toISOString()] : [];
  const where = values.length ? "WHERE created_at >= $1 AND created_at < $2" : "";
  const pairs = await pool.query(
    `SELECT COALESCE(NULLIF(source_lang,'auto'),detected_language,'unknown') AS source_language,
      target_lang AS target_language,
      COALESCE((SELECT state->>'voice_provider' FROM translation_web_history h
        WHERE h.job_id=translation_feedback.job_id),'unknown') AS voice_provider,
      count(*)::int AS total,
      count(*) FILTER(WHERE rating='good')::int AS good,
      count(*) FILTER(WHERE rating='needs_work')::int AS needs_work,
      round(avg(duration_sec),1)::float AS average_video_seconds
     FROM translation_feedback ${where} GROUP BY 1,2,3 ORDER BY total DESC,1,2,3`, values,
  );
  const reasons = await pool.query(
    `SELECT COALESCE(NULLIF(source_lang,'auto'),detected_language,'unknown') AS source_language,
       target_lang AS target_language,reason,count(*)::int AS count
     FROM translation_feedback ${where ? `${where} AND` : "WHERE"} rating='needs_work'
     GROUP BY 1,2,3 ORDER BY count DESC,1,2`, values,
  );
  return { pairs: pairs.rows, reasons: reasons.rows };
}
