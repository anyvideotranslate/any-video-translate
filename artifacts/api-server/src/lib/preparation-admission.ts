import { pool } from "@workspace/db";
import { translationPriority } from "./translation-priority";
import { hasTrialTesterAccess, TrialLimitError } from "./translation-test-quota";

/** File-content identity, not upload attempts. Cancelled/expired pending copies
 * do not count. Consumed identities remain once per account and UTC day. */
export async function preparationAdmission(input: {
  userId: string; jobId: string; action: string; fingerprint?: string; deviceId?: string;
}) {
  const {userId, jobId, action, fingerprint, deviceId} = input;
  if (!userId || !/^[a-f0-9]{32}$/.test(jobId) || !["reserve","cancel","consume","touch"].includes(action))
    throw Object.assign(Error("Invalid preparation operation."), {statusCode:400});
  if (action !== "reserve") {
    if (action === "touch") {
      await pool.query(`UPDATE trial_preparation_admissions SET expires_at=now()+interval '30 minutes'
        WHERE user_id=$1 AND preview_id=$2 AND state='pending'`, [userId,jobId]);
      return;
    }
    await pool.query(`UPDATE trial_preparation_admissions SET state=$3
      WHERE user_id=$1 AND preview_id=$2 AND state='pending'`, [userId,jobId,action==="consume"?"consumed":"cancelled"]);
    return;
  }
  if (!fingerprint || !/^[a-f0-9]{64}$/.test(fingerprint) || !deviceId || !/^[a-f0-9]{64}$/.test(deviceId))
    throw Object.assign(Error("Invalid preparation identity."), {statusCode:400});
  if (await translationPriority(userId)==="paid" || await hasTrialTesterAccess(userId)) return;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const day = (await client.query("SELECT (now() AT TIME ZONE 'UTC')::date::text AS day")).rows[0].day;
    for (const subject of [`account:${userId}`,`device:${deviceId}`].sort())
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`trial:${day}:${subject}`]);
    // Replacing a pending file releases its allowance even if its client vanished.
    await client.query(`UPDATE trial_preparation_admissions SET state='cancelled'
      WHERE user_id=$1 AND state='pending' AND preview_id<>$2`, [userId,jobId]);
    for (const [column, value, limit] of [["user_id",userId,60],["device_id",deviceId,120]] as const) {
      const result = await client.query(`SELECT count(*)::int AS used FROM trial_preparation_admissions
        WHERE day=$1 AND ${column}=$2 AND (state='consumed' OR (state='pending' AND expires_at>now()))
        AND NOT (user_id=$3 AND fingerprint=$4)`, [day,value,userId,fingerprint]);
      if (result.rows[0].used >= limit)
        throw new TrialLimitError(column==="user_id"?"trial_account_limit":"trial_device_limit");
    }
    await client.query(`INSERT INTO trial_preparation_admissions(day,user_id,fingerprint,device_id,preview_id,expires_at)
      VALUES($1,$2,$3,$4,$5,now()+interval '30 minutes')
      ON CONFLICT(day,user_id,fingerprint) DO UPDATE SET preview_id=EXCLUDED.preview_id,
      device_id=EXCLUDED.device_id,expires_at=EXCLUDED.expires_at,
      state=CASE WHEN trial_preparation_admissions.state='consumed' THEN 'consumed' ELSE 'pending' END`,
      [day,userId,fingerprint,deviceId,jobId]);
    await client.query("COMMIT");
  } catch (error) { await client.query("ROLLBACK"); throw error; }
  finally { client.release(); }
}
