import { Router, type RequestHandler } from "express";
import { clerkClient, getAuth } from "@clerk/express";
import { logger } from "../lib/logger";
import { accountAdvisoryKey, getAccountLifecycleStatus } from "../lib/account-state";
import { getCreditBalance } from "../lib/translation-billing";
import { pool } from "@workspace/db";
import { feedbackSummary } from "../lib/translation-feedback";
import { feedbackAdminPage } from "../lib/feedback-admin-page";
import { FeedbackEmailSetupError, validateEmailSender } from "../lib/feedback-email";
import africanAdminRouter from "./african-admin";
import { translationTestPage } from "../lib/translation-test-page";
import { renderAdminPage } from "../lib/private-admin-page";
import { authorizeAdminAudit, beginAdminRequest } from "../lib/admin-audit";
import { getWebsitePricing } from "../lib/website-pricing";
import { getMinuteHistory } from "../lib/minute-history";
import { adminBillingMaintenanceGate } from "../lib/billing-maintenance";
import billingCutoverRouter from "./billing-cutover";
import { providerAlertSettings, deliverProviderAlerts } from "../lib/provider-alerts";
import { providerAlertsPage } from "../lib/provider-alerts-page";
import { trialLimitsPage } from "../lib/trial-limits-page";
import { trialLimitData, setTrialDailyMinutes } from "../lib/trial-cost-safety";
import { ownerAlertConfiguration } from "../lib/owner-alert-configuration";

const router = Router();

const requireVerifiedAdmin: RequestHandler = async (req, res, next) => {
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("X-Robots-Tag", "noindex, nofollow, noarchive");
  res.setHeader("Referrer-Policy", "no-referrer");
  const { userId, sessionId } = getAuth(req);
  let auditId: string;
  try { auditId = await beginAdminRequest(req,res,userId,sessionId); }
  catch (error) {
    logger.error({ error }, "Administration blocked because audit logging is unavailable.");
    res.status(503).json({ error:"Administration audit logging is unavailable. Try again later." });
    return;
  }
  if (!userId || !sessionId) {
    res.status(401).json({ error: "Sign in to access administration." });
    return;
  }
  try {
    if (await getAccountLifecycleStatus(userId)) {
      res.status(403).json({ error: "Administrator access is required." });
      return;
    }
    const user = await clerkClient.users.getUser(userId);
    const primary = user.primaryEmailAddress;
    if (user.banned || user.locked || !primary || primary.verification?.status !== "verified" ||
        primary.emailAddress.toLowerCase() !== "admin@anyvideotranslate.com") {
      res.status(403).json({ error: "Administrator access is required." });
      return;
    }
    res.locals.adminUserId = userId;
    res.locals.adminEmail = primary.emailAddress.toLowerCase();
    await authorizeAdminAudit(auditId,userId,sessionId,res.locals.adminEmail,req.body);
    next();
  } catch (error) {
    logger.error({ error }, "Could not verify administrator access.");
    res.status(503).json({ error: "Administrator access could not be verified." });
  }
};
// One server-side guard covers every current and future admin route and method.
router.use(requireVerifiedAdmin);
router.get("/auth-diagnostics/:reference", async (req, res) => {
  if (!/^AVT-[A-F0-9]{12}$/.test(String(req.params.reference))) {
    res.status(400).json({ error: "Invalid reference." }); return;
  }
  try {
    const result = await pool.query(`SELECT reference,step,clerk_codes,oauth_status,app_version,build_number,created_at
      FROM native_auth_diagnostics WHERE reference=$1 AND created_at>now()-interval '30 days'`, [req.params.reference]);
    if (!result.rows.length) { res.status(404).json({ error: "Diagnostic not found." }); return; }
    res.json(result.rows[0]);
  } catch { res.status(503).json({ error: "Diagnostic lookup is temporarily unavailable." }); }
});
router.get("/trial-limits",(req,res)=>res.type("html").send(renderAdminPage(trialLimitsPage,req)));
router.get("/trial-limits/data",async(_req,res)=>{
  try { res.json(await trialLimitData()); }
  catch { res.status(503).json({error:"Trial safety settings are temporarily unavailable."}); }
});
router.post("/trial-limits/settings",async(req,res)=>{
  try { await setTrialDailyMinutes(req.body?.dailyMinutes); res.json(await trialLimitData()); }
  catch(error) { res.status((error as {statusCode?:number}).statusCode??503).json({error:(error as Error).message}); }
});
router.get("/provider-alerts", (req, res) => {
  res.type("html").send(renderAdminPage(providerAlertsPage, req));
});
router.get("/provider-alerts/data", async (_req, res) => {
  try {
    const incidents = await pool.query("SELECT * FROM provider_incidents ORDER BY created_at DESC LIMIT 100");
    res.json({settings: await providerAlertSettings(), incidents: incidents.rows});
  } catch { res.status(503).json({error: "Provider alerts could not be loaded."}); }
});
router.post("/provider-alerts/settings", async (req, res) => {
  try {
    const sender = typeof req.body?.sender === "string" ? req.body.sender.trim() : "";
    const configuration = ownerAlertConfiguration();
    if (configuration && sender !== configuration.sender)
      throw new FeedbackEmailSetupError("This alert sender is managed in server configuration.");
    const recipient = configuration?.recipient ?? res.locals.adminEmail;
    await validateEmailSender(sender, req.body?.sendSetupEmail === true ? recipient : undefined);
    await pool.query(`INSERT INTO provider_alert_settings(id,user_id,sender,recipient)
      VALUES(1,$1,$2,$3) ON CONFLICT(id) DO UPDATE SET user_id=excluded.user_id,
      sender=excluded.sender,recipient=excluded.recipient`,
      [res.locals.adminUserId,sender,recipient]);
    await deliverProviderAlerts();
    res.json({configured:true});
  } catch (error) {
    res.status(400).json({error: error instanceof FeedbackEmailSetupError ? error.message : "Provider alert setup could not be completed."});
  }
});
router.use(adminBillingMaintenanceGate);
router.use("/billing-cutover", billingCutoverRouter);
router.get("/pricing", async (_req, res) => {
  try {
    const regions = { USD: "US", EUR: "DE", GBP: "GB", INR: "IN" };
    const catalogs = await Promise.all(Object.entries(regions).map(async ([currency, country]) =>
      [currency, (await getWebsitePricing(country)).packs] as const));
    res.json({ source: "approved_display_prices", currencies: Object.fromEntries(catalogs) });
  } catch {
    res.status(503).json({ error: "The price catalog is temporarily unavailable." });
  }
});
router.post("/sign-in", (_req,res) => { res.json({ recorded:true }); });
router.get("/minute-history/:reference", async (req, res) => {
  const reference = String(req.params.reference).trim().toUpperCase();
  if (!/^AVT-[A-F0-9]{12}$/.test(reference)) {
    res.status(400).json({ error: "Enter a valid AVT reference." }); return;
  }
  try {
    const result = await pool.query("SELECT user_id,kind,source_id FROM minute_history_references WHERE reference=$1", [reference]);
    const source = result.rows[0];
    if (!source) { res.status(404).json({ error: "Reference not found." }); return; }
    const history = await getMinuteHistory(source.user_id);
    const entry = history.items.find(item => item.reference === reference);
    res.json({ reference, userId: source.user_id, kind: source.kind, sourceId: source.source_id,
      entry: entry ?? null, detail: entry ? null : "Source retained for support; current history detail unavailable." });
  } catch { res.status(503).json({ error: "Reference lookup is temporarily unavailable." }); }
});
router.get("/audit", async (_req,res) => {
  try {
    const result = await pool.query(`SELECT id,event_type,user_id,actor_email,method,path,details,
      status_code,occurred_at,completed_at FROM admin_audit_log ORDER BY occurred_at DESC,id DESC LIMIT 200`);
    res.json({ events:result.rows });
  } catch { res.status(503).json({ error:"Audit history is temporarily unavailable." }); }
});

function timestamp(value: number | null | undefined): string | null {
  return value == null ? null : new Date(value).toISOString();
}

function isClerkNotFound(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const candidate = error as { status?: number; statusCode?: number };
  return candidate.status === 404 || candidate.statusCode === 404;
}

function userStatus(user: { banned?: boolean; locked?: boolean }, deletionStatus: string | null) {
  if (deletionStatus === "deleted") return "deleted";
  if (deletionStatus) return "deleting";
  if (user.banned) return "banned";
  if (user.locked) return "locked";
  return "active";
}

function publicUser(user: {
  id: string;
  primaryEmailAddress?: { emailAddress: string } | null;
  firstName: string | null;
  lastName: string | null;
  primaryEmailAddressId: string | null;
  emailAddresses: Array<{ id: string; verification?: { status?: string } | null }>;
  createdAt: number;
  lastSignInAt: number | null;
  banned?: boolean;
  locked?: boolean;
}, status: string | null) {
  const primary = user.emailAddresses.find((address) => address.id === user.primaryEmailAddressId);
  const emailVerified = primary?.verification?.status === "verified";
  return {
    id: user.id,
    email: user.primaryEmailAddress?.emailAddress ?? null,
    name: [user.firstName, user.lastName].filter(Boolean).join(" ") || null,
    status: userStatus(user, status),
    emailVerified,
    createdAt: timestamp(user.createdAt),
    lastSignInAt: timestamp(user.lastSignInAt),
  };
}

router.get("/users", async (req, res) => {
  const rawOffset = Number(req.query.offset ?? 0);
  const rawLimit = Number(req.query.limit ?? 20);
  if (!Number.isSafeInteger(rawOffset) || rawOffset < 0 ||
      !Number.isSafeInteger(rawLimit) || rawLimit < 1) {
    res.status(400).json({ error: "Offset and limit must be positive integers." });
    return;
  }
  const offset = rawOffset;
  const limit = Math.min(rawLimit, 50);
  const query = typeof req.query.query === "string" ? req.query.query.trim() : "";
  try {
    const result = await clerkClient.users.getUserList({
      offset,
      limit,
      ...(query ? { query } : {}),
      orderBy: "-created_at",
    });
    const users = await Promise.all(result.data.map(async (user) => {
      const deletionStatus = await getAccountLifecycleStatus(user.id);
      return publicUser(user, deletionStatus);
    }));
    res.json({
      users,
      totalCount: result.totalCount,
      hasMore: offset + users.length < result.totalCount,
    });
  } catch (error) {
    logger.error({ error }, "Could not list Clerk users.");
    res.status(503).json({ error: "The user directory is temporarily unavailable." });
  }
});

router.get("/users/:id", async (req, res) => {
  const userId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  if (!userId) {
    res.status(400).json({ error: "A user ID is required." });
    return;
  }
  try {
    const lifecycleStatus = await getAccountLifecycleStatus(userId);
    let user;
    try {
      user = await clerkClient.users.getUser(userId);
    } catch (error) {
      if (!lifecycleStatus || !isClerkNotFound(error)) {
        if (isClerkNotFound(error)) {
          res.status(404).json({ error: "User not found." });
          return;
        }
        throw error;
      }
      const balance = await getCreditBalance(userId);
      const starterGranted = (await pool.query(
        "SELECT 1 FROM translation_starter_grants WHERE user_id = $1 AND status = 'granted'",
        [userId],
      )).rows.length > 0;
      res.json({
        userId,
        email: null,
        name: null,
        status: lifecycleStatus === "deleted" ? "deleted" : "deleting",
        emailVerified: false,
        createdAt: null,
        lastSignInAt: null,
        credits: balance,
        starterGranted,
      });
      return;
    }
    const balance = await getCreditBalance(userId);
    const primary = user.emailAddresses.find((address) => address.id === user.primaryEmailAddressId);
    res.json({
      userId: user.id,
      email: user.primaryEmailAddress?.emailAddress ?? null,
      name: [user.firstName, user.lastName].filter(Boolean).join(" ") || null,
      status: userStatus(user, lifecycleStatus),
      emailVerified: primary?.verification?.status === "verified",
      createdAt: timestamp(user.createdAt),
      lastSignInAt: timestamp(user.lastSignInAt),
      credits: balance,
      starterGranted: (await pool.query(
        "SELECT 1 FROM translation_starter_grants WHERE user_id = $1 AND status = 'granted'",
        [userId],
      )).rows.length > 0,
    });
  } catch (error) {
    logger.error({ error }, "Could not load Clerk user details.");
    res.status(503).json({ error: "User details are temporarily unavailable." });
  }
});

router.use("/african", africanAdminRouter);
router.get("/translation-test", (_req, res) => {
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("X-Robots-Tag", "noindex, nofollow");
  res.setHeader("Referrer-Policy", "no-referrer");
  try { res.type("html").send(renderAdminPage(translationTestPage,_req)); }
  catch { res.status(503).json({ error:"Administrator sign-in is unavailable." }); }
});
router.get("/translation-feedback", (_req, res) => {
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("X-Robots-Tag", "noindex, nofollow");
  res.setHeader("Referrer-Policy", "no-referrer");
  try { res.type("html").send(renderAdminPage(feedbackAdminPage,_req)); }
  catch { res.status(503).json({ error:"Administrator sign-in is unavailable." }); }
});
router.get("/translation-feedback/summary", async (_req, res) => {
  res.setHeader("Cache-Control", "private, no-store");
  try { res.json(await feedbackSummary()); }
  catch { res.status(503).json({ error: "Feedback summaries are temporarily unavailable." }); }
});
router.get("/translation-feedback/email-settings", async (_req, res) => {
  res.setHeader("Cache-Control", "private, no-store");
  try {
    const result = await pool.query("SELECT recipient,sender FROM feedback_email_settings WHERE user_id=$1", [res.locals.adminUserId]);
    res.json({ settings: result.rows[0] ?? null });
  } catch { res.status(503).json({ error: "Email settings are temporarily unavailable." }); }
});
router.post("/translation-feedback/email-settings", async (req, res) => {
  const sender = typeof req.body?.sender === "string" ? req.body.sender.trim() : "";
  try {
    const user = await clerkClient.users.getUser(res.locals.adminUserId);
    const primary = user.primaryEmailAddress;
    if (primary?.verification?.status !== "verified") { res.status(403).json({ error: "Verify your administrator email first." }); return; }
    await validateEmailSender(sender, req.body?.sendSetupEmail === true ? primary.emailAddress : undefined);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [accountAdvisoryKey(res.locals.adminUserId)]);
      if ((await client.query("SELECT 1 FROM account_deletion_state WHERE user_id=$1", [res.locals.adminUserId])).rows.length) {
        await client.query("ROLLBACK");
        res.status(403).json({ error: "This administrator account is no longer available. Weekly setup was not enabled." });
        return;
      }
      await client.query(`INSERT INTO feedback_email_settings(user_id,recipient,sender) VALUES($1,$2,$3)
        ON CONFLICT(user_id) DO UPDATE SET recipient=EXCLUDED.recipient,sender=EXCLUDED.sender,updated_at=now()`,
      [res.locals.adminUserId, primary.emailAddress, sender]);
      await client.query("COMMIT");
    } catch (error) { await client.query("ROLLBACK"); throw error; }
    finally { client.release(); }
    res.json({ saved: true });
  } catch (error) {
    if (error instanceof FeedbackEmailSetupError) { res.status(400).json({ error: error.message }); return; }
    res.status(503).json({ error: "Email setup is temporarily unavailable. Weekly setup was not enabled." });
  }
});
router.delete("/translation-feedback/email-settings", async (_req, res) => {
  try {
    await pool.query("DELETE FROM feedback_email_settings WHERE user_id=$1", [res.locals.adminUserId]);
    res.json({ saved: true });
  } catch { res.status(503).json({ error: "Email settings could not be updated." }); }
});

export default router;