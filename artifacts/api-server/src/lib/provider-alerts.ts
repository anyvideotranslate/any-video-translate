import { createHash } from "node:crypto";
import { ReplitConnectors } from "@replit/connectors-sdk";
import { pool } from "@workspace/db";
import { logger } from "./logger";
import { isVerifiedAlertOwner, ownerAlertConfiguration, ownerAlertRecipientAllowed } from "./owner-alert-configuration";

const providers = new Set(["spitch", "google", "openai", "groq", "deepgram", "sarvam", "intron"]);
let configuredOwnerId: string | undefined;
export function providerBillingFailure(status: number, detail: string) {
  return [401, 402, 403].includes(status) ||
    /insufficient[_ ](?:quota|credit|balance)|quota[_ ]exhaust|billing[_ ]hard[_ ]limit|out of credits|payment required/i.test(detail);
}
export async function providerAlertSettings() {
  const result = await pool.query(`SELECT sender,recipient,user_id AS "userId"
    FROM provider_alert_settings WHERE id=1`);
  const configuration = ownerAlertConfiguration();
  if (configuration) {
    // Shared server configuration survives publishing even when the production
    // settings table is empty. Resolve the owner in this environment's Clerk
    // tenant; never copy a development identity into production.
    if (!configuredOwnerId) {
      const { clerkClient } = await import("@clerk/express");
      const owners = await clerkClient.users.getUserList({ emailAddress: ["admin@anyvideotranslate.com"], limit: 10 });
      configuredOwnerId = owners.data.find(isVerifiedAlertOwner)?.id;
    }
    if (!configuredOwnerId) return undefined;
    return { ...configuration, userId: configuredOwnerId };
  }
  return result.rows[0] as { sender: string; recipient: string; userId: string } | undefined;
}
export async function recordProviderFailure(input: { provider: string; status: number; detail: string; jobId?: string }) {
  if (!providers.has(input.provider) || !Number.isInteger(input.status) || input.detail.length > 1200)
    throw new Error("Invalid provider incident");
  if (!providerBillingFailure(input.status, input.detail)) return;
  const detail = input.detail.replace(/(bearer\s+|api[_ -]?key[=: ]+)\S+/gi, "$1[redacted]");
  const reference = input.jobId && /^[a-f0-9]{32}$/.test(input.jobId) ? `AVT-${input.jobId.slice(0,8).toUpperCase()}` : null;
  await pool.query(`INSERT INTO provider_incidents(provider,status,detail,reference)
    VALUES($1,$2,$3,$4)`, [input.provider,input.status,detail,reference]);
  await deliverProviderAlerts();
}
export async function deliverProviderAlerts() {
  const client = await pool.connect();
  let locked = false;
  try {
    locked = Boolean((await client.query("SELECT pg_try_advisory_lock(hashtextextended('avt-provider-alerts',0)) AS locked")).rows[0]?.locked);
    if (!locked) return;
    const settings = await providerAlertSettings();
    if (!settings) return; // Incidents remain durable and visible until sender setup.
    const { clerkClient } = await import("@clerk/express");
    const owner = await clerkClient.users.getUser(settings.userId);
    if (!ownerAlertRecipientAllowed(owner, settings.recipient)) return;
    // Keep the oldest pending id/key stable after an ambiguous email response.
    // A newer failure must not create a second email before the first is acknowledged.
    const incidents = await client.query(`SELECT DISTINCT ON (provider) *
      FROM provider_incidents WHERE sent_at IS NULL ORDER BY provider,created_at,id`);
    for (const incident of incidents.rows) {
      const provider = incident.provider;
      const prefix = `avt-provider-${provider}-`;
      const recent = await client.query(`SELECT 1 FROM feedback_email_deliveries
        WHERE key LIKE $1 AND sent_at>now()-interval '1 hour' LIMIT 1`, [prefix + "%"]);
      if (recent.rows.length) continue;
      const key = prefix + createHash("sha256").update(String(incident.id)).digest("hex").slice(0,32);
      const response = await new ReplitConnectors().proxy("resend", "/emails", {
        method: "POST", headers: {"Idempotency-Key": key},
        body: {from: settings.sender, to: [settings.recipient],
          subject: `AVT: ${provider} billing or authentication failure`,
          text: `Provider: ${provider}\nStatus: ${incident.status}\nError: ${incident.detail}\nReference: ${incident.reference ?? "Unavailable"}\nAffected translations may be unavailable. Check the provider account immediately.\nNo customer media or transcript is included.`},
      });
      if (!response.ok) throw new Error("Owner provider alert email was not accepted");
      const receipt = await response.json() as {id?: string};
      if (!receipt.id) throw new Error("Owner provider alert email receipt missing");
      await client.query("INSERT INTO feedback_email_deliveries(key) VALUES($1) ON CONFLICT DO NOTHING", [key]);
      await client.query(`UPDATE provider_incidents SET sent_at=now()
        WHERE provider=$1 AND created_at<=$2 AND sent_at IS NULL`, [provider, incident.created_at]);
    }
  } finally {
    if (locked) await client.query("SELECT pg_advisory_unlock(hashtextextended('avt-provider-alerts',0))");
    client.release();
  }
}
export function startProviderAlertDelivery() {
  const run = () => {
    void deliverProviderAlerts().catch(() => logger.warn("Provider alert delivery pending; check private provider alert settings"));
    void import("./trial-limit-alerts").then(m=>m.deliverTrialLimitAlerts())
      .catch(()=>logger.warn("Trial limit alert delivery pending; check private provider alert settings"));
  };
  run();
  const timer = setInterval(run, 30_000); timer.unref();
}
