import { createHash } from "node:crypto";
import { ReplitConnectors } from "@replit/connectors-sdk";
import { pool } from "@workspace/db";
import { feedbackSummary } from "./translation-feedback";
import { logger } from "./logger";
import { senderEmailAddress } from "./owner-alert-configuration";

export function weeklyWindow(now = new Date()) {
  const end = new Date(now);
  end.setUTCHours(0, 0, 0, 0);
  end.setUTCDate(end.getUTCDate() - (end.getUTCDay() + 6) % 7);
  const start = new Date(end.getTime() - 7 * 86400000);
  const local = Object.fromEntries(new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Stockholm", weekday: "short", hour: "2-digit", hourCycle: "h23",
  }).formatToParts(now).map(p => [p.type, p.value]));
  // One complete UTC reporting week; deliver Monday at/after 09:00 Stockholm.
  const due = local.weekday !== "Mon" || Number(local.hour) >= 9;
  return { start, end, due, week: start.toISOString().slice(0, 10) };
}
export function summaryText(summary: Awaited<ReturnType<typeof feedbackSummary>>, start: Date, end: Date) {
  return [
    `AVT translation feedback — ${start.toISOString().slice(0, 10)} to ${end.toISOString().slice(0, 10)} (end exclusive, UTC)`,
    "",
    ...summary.pairs.map(p => `${p.source_language} → ${p.target_language}: ${p.total} ratings, ${p.good} thumbs up, ${p.needs_work} thumbs down; average video ${p.average_video_seconds}s`),
    ...(!summary.pairs.length ? ["No ratings were received in this period."] : []),
    "", "Most common improvement reasons:",
    ...summary.reasons.map(r => `${r.source_language} → ${r.target_language}: ${String(r.reason).replaceAll("_", " ")} (${r.count})`),
    ...(!summary.reasons.length ? ["None."] : []),
    "", "Only aggregated feedback is included; no video, transcript, customer identity or free-text comment is emailed.",
  ].join("\n");
}
export class FeedbackEmailSetupError extends Error {}

export async function validateEmailSender(sender: string, setupRecipient?: string) {
  let address: string;
  try { address = senderEmailAddress(sender); }
  catch {
    throw new FeedbackEmailSetupError("Enter an email address on your verified sending domain.");
  }
  const response = await new ReplitConnectors().proxy("resend", "/domains", { method: "GET" });
  const body = await response.json() as { data?: { name: string; status: string }[]; message?: string; error?: string };
  if (!response.ok) {
    // A send-only credential is valid for delivery, but cannot inspect domains.
    if (![401, 403].includes(response.status) || !/only send emails/i.test(body.message ?? body.error ?? "")) {
      throw new FeedbackEmailSetupError("Connect Resend and verify your sending domain first.");
    }
    if (!setupRecipient) {
      throw new FeedbackEmailSetupError("Your Resend connection has send-only access. Allow one setup email to check the sender.");
    }
    const check = await new ReplitConnectors().proxy("resend", "/emails", {
      method: "POST",
      headers: { "Idempotency-Key": `avt-feedback-setup-${createHash("sha256").update(JSON.stringify([sender, setupRecipient])).digest("hex").slice(0, 40)}` },
      body: {
        from: sender, to: [setupRecipient], subject: "AVT weekly feedback — sender setup check",
        text: "You requested a sender setup check for Any Video Translate weekly feedback summaries. This email contains no customer feedback, identities, videos or transcripts. Receiving it does not by itself mean the weekly subscription was saved.",
      },
    });
    if (!check.ok) throw new FeedbackEmailSetupError("Resend did not accept the setup email. Verify your sending domain in Resend before enabling summaries.");
    const receipt = await check.json() as { id?: string };
    if (!receipt.id) throw new FeedbackEmailSetupError("The email service returned no setup receipt. Weekly setup was not enabled.");
    return;
  }
  const domain = address.split("@")[1].toLowerCase();
  if (!body.data?.some(d => d.name.toLowerCase() === domain && d.status === "verified")) {
    throw new FeedbackEmailSetupError("Verify this sending domain in Resend before enabling weekly summaries.");
  }
}
let running = false;
export async function sendWeeklyFeedbackSummaries(now = new Date()) {
  if (running) return;
  const { start, end, due, week } = weeklyWindow(now);
  if (!due) return;
  running = true;
  const client = await pool.connect().catch(error => { running = false; throw error; });
  let locked = false;
  try {
    locked = Boolean((await client.query("SELECT pg_try_advisory_lock(hashtextextended('avt-feedback-email',0)) AS locked")).rows[0]?.locked);
    if (!locked) return;
    const settings = await client.query<{ user_id: string; recipient: string; sender: string }>(
      "SELECT user_id,recipient,sender FROM feedback_email_settings",
    );
    if (!settings.rows.length) return;
    const text = summaryText(await feedbackSummary(start, end), start, end);
    for (const setting of settings.rows) {
      // Revalidate the recipient's current verified admin account every week.
      const { clerkClient } = await import("@clerk/express");
      const user = await clerkClient.users.getUser(setting.user_id);
      if (user.banned || user.locked || user.primaryEmailAddress?.verification?.status !== "verified" ||
          user.primaryEmailAddress.emailAddress.toLowerCase() !== setting.recipient.toLowerCase() ||
          setting.recipient.toLowerCase() !== "admin@anyvideotranslate.com") continue;
      if ((await client.query("SELECT 1 FROM account_deletion_state WHERE user_id=$1", [setting.user_id])).rows.length) continue;
      const key = `avt-feedback-${week}-${createHash("sha256").update(setting.user_id).digest("hex").slice(0, 20)}`;
      if ((await client.query("SELECT 1 FROM feedback_email_deliveries WHERE key=$1", [key])).rows.length) continue;
      const response = await new ReplitConnectors().proxy("resend", "/emails", {
        method: "POST",
        headers: { "Idempotency-Key": key },
        body: { from: setting.sender, to: [setting.recipient], subject: `AVT weekly translation feedback — ${week}`, text },
      });
      if (!response.ok) throw new Error("The weekly feedback email was not accepted.");
      const receipt = await response.json() as { id?: string };
      if (!receipt.id) throw new Error("The email service returned no delivery receipt.");
      await client.query("INSERT INTO feedback_email_deliveries(key) VALUES($1) ON CONFLICT DO NOTHING", [key]);
    }
  } finally {
    if (locked) await client.query("SELECT pg_advisory_unlock(hashtextextended('avt-feedback-email',0))");
    client.release(); running = false;
  }
}
export function startFeedbackEmailSchedule() {
  const run = () => void sendWeeklyFeedbackSummaries().catch(() => logger.warn("Weekly feedback email delivery unavailable; check the private feedback email setup."));
  run();
  const timer = setInterval(run, 15 * 60 * 1000);
  timer.unref();
}
