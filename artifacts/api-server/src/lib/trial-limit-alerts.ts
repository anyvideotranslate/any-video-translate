import { ReplitConnectors } from "@replit/connectors-sdk";
import { pool } from "@workspace/db";
import { providerAlertSettings } from "./provider-alerts";
import { ownerAlertRecipientAllowed } from "./owner-alert-configuration";

/** Durable (UTC day, threshold) dedup plus provider idempotency on ambiguous sends. */
export async function deliverTrialLimitAlerts() {
  const client=await pool.connect();
  let locked=false;
  try {
    locked=Boolean((await client.query("SELECT pg_try_advisory_lock(hashtextextended('avt-trial-alerts',0)) AS locked")).rows[0]?.locked);
    if (!locked) return;
    const settings=await providerAlertSettings();
    if (!settings) return;
    const {clerkClient}=await import("@clerk/express");
    const owner=await clerkClient.users.getUser(settings.userId);
    if (!ownerAlertRecipientAllowed(owner,settings.recipient)) return;
    const alerts=await client.query("SELECT * FROM trial_limit_alerts WHERE sent_at IS NULL ORDER BY day,threshold");
    for (const row of alerts.rows) {
      const key=`avt-trial-limit-${row.day instanceof Date?row.day.toISOString().slice(0,10):row.day}-${row.threshold}`;
      const response=await new ReplitConnectors().proxy("resend","/emails",{
        method:"POST",headers:{"Idempotency-Key":key},
        body:{from:settings.sender,to:[settings.recipient],
          subject:`AVT: free/tester safety budget ${row.threshold}%`,
          text:`UTC day: ${row.day}\nThreshold: ${row.threshold}%\nConservatively reserved usage: ${row.used_seconds} standard-equivalent seconds.\nDaily cap: ${row.limit_seconds} seconds.\nAt 100%, non-paid provider work is paused until midnight UTC or an admin cap increase. Paid users are excluded. No customer media or transcripts are included.`},
      });
      if (!response.ok || !(await response.json() as {id?:string}).id) throw Error("Trial limit email not accepted");
      await client.query("UPDATE trial_limit_alerts SET sent_at=now() WHERE day=$1 AND threshold=$2",[row.day,row.threshold]);
    }
  } finally {
    if (locked) await client.query("SELECT pg_advisory_unlock(hashtextextended('avt-trial-alerts',0))");
    client.release();
  }
}
