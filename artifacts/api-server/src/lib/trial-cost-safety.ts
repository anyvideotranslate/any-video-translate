import { pool } from "@workspace/db";
import { translationPriority } from "./translation-priority";
import { SITE_LIMIT_MESSAGE, TrialLimitError } from "./translation-test-quota";
import { deliverTrialLimitAlerts } from "./trial-limit-alerts";
import { ownerAlertConfiguration } from "./owner-alert-configuration";

export async function trialLimitData() {
  const result=await pool.query(`SELECT
    (now() AT TIME ZONE 'UTC')::date::text AS day,
    coalesce((SELECT daily_minutes FROM trial_limit_settings WHERE id=1),300) AS "dailyMinutes",
    coalesce((SELECT sum(seconds)::int FROM trial_cost_reservations
      WHERE day=(now() AT TIME ZONE 'UTC')::date),0) AS "usedSeconds"`);
  const alerts=await pool.query(`SELECT threshold,created_at,sent_at FROM trial_limit_alerts
    WHERE day=(now() AT TIME ZONE 'UTC')::date ORDER BY threshold`);
  const settings=await pool.query("SELECT 1 FROM provider_alert_settings WHERE id=1");
  return {...result.rows[0],alerts:alerts.rows,emailConfigured:settings.rows.length>0 || !!ownerAlertConfiguration()};
}
export async function setTrialDailyMinutes(value: unknown) {
  if (!Number.isSafeInteger(value) || Number(value)<1 || Number(value)>100000)
    throw Object.assign(Error("Daily minutes must be a whole number from 1 to 100000."),{statusCode:400});
  const client=await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('trial-cost-budget',0))");
    await client.query(`INSERT INTO trial_limit_settings(id,daily_minutes) VALUES(1,$1)
      ON CONFLICT(id) DO UPDATE SET daily_minutes=EXCLUDED.daily_minutes`,[value]);
    await client.query(`INSERT INTO trial_limit_alerts(day,threshold,used_seconds,limit_seconds)
      SELECT (now() AT TIME ZONE 'UTC')::date,t.threshold,u.used,$1::int*60
      FROM (VALUES(80),(100)) t(threshold), (SELECT coalesce(sum(seconds),0)::int AS used
        FROM trial_cost_reservations WHERE day=(now() AT TIME ZONE 'UTC')::date) u
      WHERE u.used*100 >= $1::int*60*t.threshold ON CONFLICT DO NOTHING`,[value]);
    await client.query("COMMIT");
  } catch(error) { await client.query("ROLLBACK"); throw error; }
  finally { client.release(); }
  void deliverTrialLimitAlerts().catch(()=>{});
}
/** Reserve conservatively BEFORE provider work. Failed/cancelled work still costs
 * providers, so these reservations never refill the daily budget. Not customer billing. */
export async function reserveTrialCost(userId:string,operation:string,seconds:number) {
  if (!Number.isSafeInteger(seconds)||seconds<1||seconds>100000||!/^((prep|job):)[a-f0-9]{32}$/.test(operation))
    throw Object.assign(Error("Invalid trial cost reservation."),{statusCode:400});
  // Every entry path checks server purchase identity before touching trial counters.
  if (await translationPriority(userId)==="paid") return;
  const client=await pool.connect();
  let exceeded=false;
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('trial-cost-budget',0))");
    const row=(await client.query(`SELECT (now() AT TIME ZONE 'UTC')::date::text AS day,
      coalesce((SELECT daily_minutes FROM trial_limit_settings WHERE id=1),300)*60 AS cap,
      coalesce((SELECT sum(seconds)::int FROM trial_cost_reservations
        WHERE day=(now() AT TIME ZONE 'UTC')::date),0) AS used`)).rows[0];
    const prior=(await client.query("SELECT user_id,seconds FROM trial_cost_reservations WHERE day=$1 AND operation=$2",[row.day,operation])).rows[0];
    if (prior && prior.user_id!==userId) throw Error("Conflicting trial operation.");
    const extra=Math.max(0,seconds-(prior?.seconds??0));
    exceeded=extra>0 && row.used+extra>row.cap;
    const used=exceeded?row.used:row.used+extra;
    if (!exceeded) await client.query(`INSERT INTO trial_cost_reservations(day,operation,user_id,seconds)
      VALUES($1,$2,$3,$4) ON CONFLICT(day,operation) DO UPDATE SET seconds=greatest(trial_cost_reservations.seconds,EXCLUDED.seconds)`,
      [row.day,operation,userId,seconds]);
    for (const threshold of [80,100]) {
      if (used*100>=row.cap*threshold || (threshold===100 && exceeded))
        await client.query(`INSERT INTO trial_limit_alerts(day,threshold,used_seconds,limit_seconds)
          VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING`,[row.day,threshold,used,row.cap]);
    }
    await client.query("COMMIT");
  } catch(error) { await client.query("ROLLBACK"); throw error; }
  finally { client.release(); }
  // Email outages cannot authorize spending or change customer billing.
  void deliverTrialLimitAlerts().catch(()=>{});
  if (exceeded) throw new TrialLimitError("trial_site_limit",SITE_LIMIT_MESSAGE);
}
