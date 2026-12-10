import assert from "node:assert/strict";
import { after, mock, test } from "node:test";
import { createServer } from "node:http";
import express from "express";

const id = "a".repeat(32);
const rows = new Map(), deliveries = new Set(), emails = [];
const job = { job_id: id, stage: "done", source_lang: "auto", target_lang: "en",
  detected_language: "ta", providers_used: ["groq", "sarvam", "openai", "google"], duration_sec: 9 };
let deleting = false, failSend = false, restrictedDomainRead = false, emailSettings = [];
const pairs = [{ source_language: "ta", target_language: "en", total: 1, good: 0, needs_work: 1, average_video_seconds: 9 }];
const reasons = [{ source_language: "ta", target_language: "en", reason: "wrong_words", count: 1 }];
async function query(sql, v = []) {
  if (sql.includes("INSERT INTO admin_audit_log")) return { rows: [{ id: "synthetic-audit" }] };
  if (sql.includes("pg_try_advisory_lock")) return { rows: [{ locked: true }] };
  if (sql.includes("account_deletion_state")) return { rows: deleting ? [{}] : [] };
  if (sql.includes("INSERT INTO translation_feedback")) {
    const old = rows.get(v[0]);
    if (old && old.user_id !== v[1]) return { rows: [], rowCount: 0 };
    rows.set(v[0], { job_id: v[0], user_id: v[1], source_lang: v[2], target_lang: v[3],
      detected_language: v[4], providers_used: JSON.parse(v[5]), duration_sec: v[6],
      rating: v[7], reason: v[8], comment: v[9] });
    return { rows: [{ job_id: v[0] }], rowCount: 1 };
  }
  if (sql.includes("SELECT rating,reason,comment")) {
    const row = rows.get(v[1]); return { rows: row?.user_id === v[0] ? [row] : [] };
  }
  if (sql.includes("FROM translation_feedback") && sql.includes("avg(")) return { rows: pairs };
  if (sql.includes("FROM translation_feedback") && sql.includes("GROUP BY")) return { rows: reasons };
  if (sql.includes("SELECT user_id,recipient,sender")) return { rows: emailSettings };
  if (sql.includes("INSERT INTO feedback_email_settings")) {
    emailSettings = [{ user_id: v[0], recipient: v[1], sender: v[2] }]; return { rows: [] };
  }
  if (sql.includes("SELECT 1 FROM feedback_email_deliveries")) return { rows: deliveries.has(v[0]) ? [{}] : [] };
  if (sql.includes("INSERT INTO feedback_email_deliveries")) { deliveries.add(v[0]); return { rows: [] }; }
  return { rows: [] };
}
const pool = { query, connect: async () => ({ query, release() {} }) };
mock.module("@workspace/db", { namedExports: { pool } });
mock.module("../src/lib/account-state.ts", { namedExports: {
  isAccountActive: async () => !deleting,
  withAccountAdvisoryLock: async (_userId, operation) => operation(pool),
  accountAdvisoryKey: u => u, getAccountLifecycleStatus: async () => deleting ? "deleting" : null,
} });
mock.module("@clerk/express", { namedExports: {
  getAuth: req => ({ userId: req.headers["x-test-user"] ?? null, sessionId: req.headers["x-test-user"] ? "synthetic-session" : null }),
  clerkClient: { users: { getUser: async userId => ({
    id: userId, primaryEmailAddress: { emailAddress: "admin@anyvideotranslate.com",
      verification: { status: userId === "unverified" ? "unverified" : "verified" } },
    banned: userId === "banned", locked: false,
  }) } },
} });
mock.module("@replit/connectors-sdk", { namedExports: { ReplitConnectors: class {
  async proxy(name, path, options) {
    assert.equal(name, "resend");
    if (path === "/domains") return restrictedDomainRead
      ? Response.json({ message: "This API key is restricted to only send emails" }, { status: 401 })
      : Response.json({ data: [{ name: "example.test", status: "verified" }] });
    if (failSend) return Response.json({ error: "failure" }, { status: 503 });
    emails.push(options);
    return Response.json({ id: `email_${emails.length}` });
  }
} } });
const worker = createServer((req, res) => {
  res.setHeader("Content-Type", "application/json");
  if (req.url === `/jobs/${id}` && ["ordinary", "guest:test"].includes(req.headers["x-test-owner"])) {
    res.end(JSON.stringify(job));
  } else { res.statusCode = 404; res.end("{}"); }
});
await new Promise(resolve => worker.listen(0, "127.0.0.1", resolve));
mock.module("../src/lib/web-translation-history.ts", { namedExports: {
  workerHeaders: user => ({ "x-test-owner": user }),
  workerUrl: path => new URL(path, `http://127.0.0.1:${worker.address().port}`),
  readWebJob: async () => null,
} });
const { parseFeedback, saveFeedback, getFeedback, feedbackSummary } = await import("../src/lib/translation-feedback.ts");
const { weeklyWindow, summaryText, sendWeeklyFeedbackSummaries, validateEmailSender } = await import("../src/lib/feedback-email.ts");
const { default: feedbackRouter } = await import("../src/routes/translation-feedback.ts");
const { default: adminRouter } = await import("../src/routes/admin.ts");
process.env.AVT_ADMIN_EMAILS = "admin@example.test";
const app = express(); app.use(express.json());
app.use((req, res, next) => { if (req.headers["x-test-guest"]) res.locals.guestId = req.headers["x-test-guest"]; next(); });
app.use("/feedback", feedbackRouter); app.use("/admin", adminRouter);
const server = app.listen(0, "127.0.0.1");
await new Promise(resolve => server.once("listening", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
after(() => { server.close(); worker.close(); });

test("strict reasons, rating, optional short comment, and clearing a previous negative reason", () => {
  for (const reason of ["wrong_words", "voice_sounds_off", "wrong_language", "out_of_sync", "other"]) {
    assert.equal(parseFeedback({ rating: "needs_work", reason }).reason, reason);
  }
  assert.deepEqual(parseFeedback({ rating: "good", reason: "other", comment: "old" }), { rating: "good", reason: null, comment: null });
  assert.equal(parseFeedback({ rating: "needs_work", reason: "other", comment: "  note  " }).comment, "note");
  for (const body of [{ rating: "bad" }, { rating: "needs_work" }, { rating: "needs_work", reason: "invalid" },
    { rating: "needs_work", reason: "other", comment: "x".repeat(301) }, { rating: "good", comment: 123 }]) {
    assert.throws(() => parseFeedback(body));
  }
});
test("metadata is trusted only from the owned server job and one rating per job updates without duplication", async () => {
  assert.equal(await saveFeedback("ordinary", id, parseFeedback({ rating: "needs_work", reason: "other", comment: "short note" })), true);
  assert.deepEqual(rows.get(id).providers_used, job.providers_used);
  assert.equal(rows.get(id).source_lang, "auto"); assert.equal(rows.get(id).detected_language, "ta");
  assert.equal(rows.get(id).duration_sec, 9);
  assert.equal(await saveFeedback("ordinary", id, parseFeedback({ rating: "good" })), true);
  assert.equal(rows.size, 1); assert.equal(rows.get(id).reason, null);
  assert.equal((await getFeedback("ordinary", id)).rating, "good");
  assert.equal(await getFeedback("different-owner", id), null);
  assert.equal(await saveFeedback("different-owner", id, parseFeedback({ rating: "good" })), false);
});
test("account deletion admission blocks new feedback writes", async () => {
  deleting = true;
  assert.equal(await saveFeedback("ordinary", id, parseFeedback({ rating: "good" })), false);
  deleting = false;
});
test("HTTP feedback requires authentication, validates reason, and accepts native guest-owned jobs", async () => {
  assert.equal((await fetch(`${origin}/feedback/jobs/${id}/rating`, { method: "POST", headers: { "Content-Type": "application/json" }, body: '{"rating":"good"}' })).status, 401);
  assert.equal((await fetch(`${origin}/feedback/jobs/${id}/rating`, { method: "POST", headers: { "Content-Type": "application/json", "x-test-user": "ordinary" }, body: '{"rating":"needs_work"}' })).status, 400);
  rows.clear();
  const r = await fetch(`${origin}/feedback/jobs/${id}/rating`, { method: "POST", headers: { "Content-Type": "application/json", "x-test-guest": "guest:test" },
    body: JSON.stringify({ rating: "needs_work", reason: "wrong_words", target_lang: "forged", providers_used: ["forged"], duration_sec: 999 }) });
  assert.equal(r.status, 200); assert.equal((await r.json()).saved, true);
  assert.equal(rows.get(id).target_lang, "en"); assert.equal(rows.get(id).duration_sec, 9);
});
test("private backend admin page and summaries reject unauthenticated, unverified and banned accounts", async () => {
  for (const [user, expected] of [[null, 401], ["unverified", 403], ["banned", 403]]) {
    assert.equal((await fetch(`${origin}/admin/translation-feedback`, { headers: user ? { "x-test-user": user } : {} })).status, expected);
  }
  const r = await fetch(`${origin}/admin/translation-feedback`, { headers: { "x-test-user": "admin" } });
  assert.equal(r.status, 200); assert.match(await r.text(), /BACKEND TEST AREA ONLY/);
  const summary = await feedbackSummary(); assert.deepEqual(summary, { pairs, reasons });
});
test("weekly schedule uses previous complete UTC week and Monday 09:00 Stockholm", () => {
  const early = weeklyWindow(new Date("2026-10-05T06:59:00Z")); assert.equal(early.due, false);
  const scheduled = weeklyWindow(new Date("2026-10-05T07:00:00Z")); assert.equal(scheduled.due, true);
  assert.equal(scheduled.start.toISOString(), "2026-09-28T00:00:00.000Z");
  assert.equal(scheduled.end.toISOString(), "2026-10-05T00:00:00.000Z");
  const winter = weeklyWindow(new Date("2026-12-07T08:00:00Z")); assert.equal(winter.due, true);
  assert(!summaryText({ pairs, reasons }, early.start, early.end).includes("short note"));
});
test("email requires a verified sender; weekly accepted delivery is idempotent and failures remain retryable", async () => {
  await validateEmailSender("reports@example.test");
  await assert.rejects(validateEmailSender("reports@unverified.test"));
  emailSettings = [{ user_id: "admin", recipient: "admin@anyvideotranslate.com", sender: "reports@example.test" }];
  const now = new Date("2026-10-05T07:00:00Z");
  failSend = true; await assert.rejects(sendWeeklyFeedbackSummaries(now)); assert.equal(deliveries.size, 0);
  failSend = false; await sendWeeklyFeedbackSummaries(now); await sendWeeklyFeedbackSummaries(now);
  assert.equal(emails.length, 1); assert.equal(deliveries.size, 1);
  assert.deepEqual(emails[0].body.to, ["admin@anyvideotranslate.com"]);
  assert.match(emails[0].headers["Idempotency-Key"], /^avt-feedback-/);
  assert(!emails[0].body.text.includes("short note"));
});

test("send-only setup requires explicit consent and always uses the verified administrator recipient", async () => {
  restrictedDomainRead = true; emails.length = 0; emailSettings = [];
  try {
    const setup = async extra => fetch(`${origin}/admin/translation-feedback/email-settings`, {
      method: "POST", headers: { "Content-Type": "application/json", "x-test-user": "admin" },
      body: JSON.stringify({ sender: "reports@example.test", recipient: "forged@example.test", ...extra }),
    });
    const noConsent = await setup({});
    assert.equal(noConsent.status, 400); assert.match((await noConsent.json()).error, /Allow one setup email/);
    assert.equal(emails.length, 0); assert.equal(emailSettings.length, 0);
    failSend = true;
    assert.equal((await setup({ sendSetupEmail: true })).status, 400);
    assert.equal(emailSettings.length, 0);
    failSend = false;
    assert.equal((await setup({ sendSetupEmail: true })).status, 200);
    assert.equal(emails.length, 1);
    assert.deepEqual(emails[0].body.to, ["admin@anyvideotranslate.com"]);
    assert.equal(emailSettings[0].recipient, "admin@anyvideotranslate.com");
    assert.match(emails[0].headers["Idempotency-Key"], /^avt-feedback-setup-/);
    assert(!emails[0].body.text.includes("short note"));
    deleting = true;
    assert.equal((await setup({ sendSetupEmail: true })).status, 403);
    assert.equal(emails.length, 1);
  } finally { deleting = false; failSend = false; restrictedDomainRead = false; }
});
