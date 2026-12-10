import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { Request, Response } from "express";
import { pool } from "@workspace/db";

export const FREE_LIMIT_MESSAGE = "You’ve used today’s free translations. Buy minutes to keep going, or come back tomorrow.";
export const SITE_LIMIT_MESSAGE = "Free translations are temporarily paused because today’s service limit has been reached. Buy minutes to keep going, or come back tomorrow.";
type Admission = "intent" | "job";
export class TrialLimitError extends Error {
  statusCode = 429;
  constructor(public code: string, message = FREE_LIMIT_MESSAGE) { super(message); }
}
export async function hasTrialTesterAccess(userId: string) {
  const result = await pool.query(`SELECT 1 FROM translation_tester_redemptions r
    JOIN translation_promo_grants g ON g.id=r.grant_id AND g.user_id=r.user_id
    WHERE r.user_id=$1 AND g.expires_at>now() LIMIT 1`, [userId]);
  return result.rows.length > 0;
}
/** Device IDs are anti-abuse signals, never authentication or payment proof. */
export async function trialDevice(req: Request, res: Response, userId: string) {
  const claim = await pool.query("SELECT device_id FROM translation_starter_grants WHERE user_id=$1", [userId]);
  const saved = claim.rows[0]?.device_id as string | undefined;
  const native = req.header("x-trial-device");
  let id = saved && !saved.startsWith("web-account:") ? saved :
    native && /^[a-zA-Z0-9:_-]{8,128}$/.test(native) ? native : "";
  if (!id) {
    const secret = process.env.SESSION_SECRET;
    if (!secret) throw Error("Device signing is unavailable");
    const sign = (value: string) => createHmac("sha256",secret).update("trial-device:"+value).digest("hex");
    const cookie = /(?:^|;\s*)avt_trial_device=([a-f0-9-]{36})\.([a-f0-9]{64})(?:;|$)/.exec(req.header("cookie") ?? "");
    if (cookie && timingSafeEqual(Buffer.from(cookie[2]),Buffer.from(sign(cookie[1])))) id=cookie[1];
    else {
      id=randomUUID();
      res.append("Set-Cookie",`avt_trial_device=${id}.${sign(id)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000${process.env.NODE_ENV==="production"?"; Secure":""}`);
    }
  }
  return createHash("sha256").update(id).digest("hex");
}
export async function reserveTranslationTestAdmission(kind: Admission, userId: string, deviceId: string): Promise<string> {
  const client=await pool.connect();
  try {
    await client.query("BEGIN");
    // One atomic transaction across both subjects; sorted lock order prevents deadlocks.
    const subjects=[`account:${userId}`,`device:${deviceId}`].sort();
    const day=(await client.query("SELECT (now() AT TIME ZONE 'UTC')::date::text AS day")).rows[0].day;
    const column=kind==="job"?"starts":"preparations";
    for (const subject of subjects) {
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[`trial:${day}:${subject}`]);
      const limit=subject.startsWith("account:")?(kind==="job"?20:60):(kind==="job"?40:120);
      const row=await client.query(`INSERT INTO trial_daily_usage(day,subject,${column}) VALUES($1,$2,1)
        ON CONFLICT(day,subject) DO UPDATE SET ${column}=trial_daily_usage.${column}+1
        WHERE trial_daily_usage.${column}<$3 RETURNING subject`,[day,subject,limit]);
      if (!row.rows.length) throw new TrialLimitError(subject.startsWith("account:")?"trial_account_limit":"trial_device_limit");
    }
    await client.query("COMMIT");
    return JSON.stringify({day,subjects});
  } catch(error) { await client.query("ROLLBACK"); throw error; }
  finally { client.release(); }
}
export async function releaseTranslationTestAdmission(kind: Admission, token: string) {
  const {day,subjects}=JSON.parse(token) as {day:string;subjects:string[]};
  const column=kind==="job"?"starts":"preparations";
  await pool.query(`UPDATE trial_daily_usage SET ${column}=greatest(0,${column}-1)
    WHERE day=$1 AND subject=ANY($2::text[])`,[day,subjects]);
}
export function secondsUntilNextUtcDay(): number {
  const now=new Date();
  return Math.max(1,Math.ceil((Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),now.getUTCDate()+1)-now.getTime())/1000));
}
