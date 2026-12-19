import { Router } from "express";
import { clerkClient } from "@clerk/express";
import { pool } from "@workspace/db";
import { africanConfig } from "../lib/african-languages";
import { withAccountAdvisoryLock } from "../lib/account-state";
import { welcomeMinutes } from "../lib/promo-minutes";
import { workerHeaders } from "../lib/web-translation-history";
import { workerFetch } from "../lib/worker-client";
import { assertSecondsBilling, billingConfiguration } from "../lib/billing-units";
import { issueTesterCode } from "../lib/tester-codes";

const router = Router();
router.use((_req, res, next) => { res.setHeader("Cache-Control", "private, no-store"); next(); });
router.get("/settings", async (_req, res) => {
  try {
    const result = await pool.query("SELECT email,enabled,updated_at FROM african_early_access ORDER BY email");
    const grants = await pool.query(`SELECT id,email,minutes,remaining_minutes,admin_email,admin_id,
      created_at,expires_at,note,'promo' AS status FROM translation_promo_grants
      UNION ALL SELECT id,user_id,minutes,NULL,admin_id,admin_id,created_at,NULL,
      'Legacy grant — already added to regular balance','legacy' FROM african_minute_grants WHERE status='granted'
      ORDER BY created_at DESC`);
    const { version } = await billingConfiguration();
    const scale = version === 1 ? 60 : 1;
    res.json({ accounts: result.rows, languages: africanConfig(), welcomeMinutes: (await welcomeMinutes()) * scale / 60,
      unit_version: 2, grants: grants.rows.map(g => ({...g, minutes:g.minutes*scale,
        remaining_minutes:g.remaining_minutes === null ? null : g.remaining_minutes*scale})),
      totalGrantedMinutes: grants.rows.reduce((sum,g) => sum+g.minutes*scale,0) });
  } catch { res.status(503).json({ error: "Early-access settings are unavailable." }); }
});
router.post("/accounts", async (req, res) => {
  const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
  const enabled = req.body?.enabled;
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || typeof enabled !== "boolean") {
    res.status(400).json({ error: "Enter a valid email and access status." }); return;
  }
  try {
    await pool.query(`INSERT INTO african_early_access(email,enabled,updated_by) VALUES($1,$2,$3)
      ON CONFLICT(email) DO UPDATE SET enabled=EXCLUDED.enabled,updated_by=EXCLUDED.updated_by,updated_at=now()`,
    [email, enabled, res.locals.adminUserId]);
    res.json({ saved: true });
  } catch { res.status(503).json({ error: "Early access could not be changed." }); }
});
router.post("/welcome", async (req, res) => {
  const minutes = req.body?.minutes;
  if (!Number.isSafeInteger(minutes) || minutes < 0 || minutes > 10000) {
    res.status(400).json({ error: "Enter 0–10,000 welcome minutes." }); return;
  }
  try {
    await assertSecondsBilling();
    await pool.query("UPDATE translation_credit_settings SET welcome_minutes=$1,updated_by=$2,updated_at=now() WHERE id=1",
      [minutes * 60,res.locals.adminUserId]);
    res.json({ saved: true, welcomeMinutes: minutes });
  } catch { res.status(503).json({ error: "Welcome minutes could not be changed." }); }
});
router.post("/grants", async (req, res) => {
  const { email, minutes, id, note } = req.body ?? {};
  if (typeof email !== "string" || email.length > 254 || !Number.isSafeInteger(minutes) || minutes < 1 ||
      minutes > 10000 || typeof id !== "string" || !/^[a-f0-9-]{36}$/.test(id) ||
      typeof note !== "string" || !note.trim() || note.length > 500) {
    res.status(400).json({ error: "A tester email, 1–10,000 minutes, a note and a grant ID are required." }); return;
  }
  try {
    await assertSecondsBilling();
    const normalized = email.trim().toLowerCase();
    const result = await clerkClient.users.getUserList({ emailAddress: [normalized], limit: 100 });
    const user = result.data.find(user => !user.banned && !user.locked &&
      user.primaryEmailAddress?.emailAddress.toLowerCase() === normalized &&
      user.primaryEmailAddress.verification?.status === "verified");
    if (!user) { res.status(400).json({ error: "The tester must sign in and verify this primary email before a grant." }); return; }
    await withAccountAdvisoryLock(user.id, async client => {
      if ((await client.query("SELECT 1 FROM account_deletion_state WHERE user_id=$1", [user.id])).rows.length) {
        throw new Error("This account is unavailable.");
      }
      await client.query(`INSERT INTO translation_promo_grants(id,user_id,email,minutes,remaining_minutes,admin_id,admin_email,note)
        VALUES($1,$2,$3,$4,$4,$5,$6,$7) ON CONFLICT(id) DO NOTHING`,
      [id,user.id,normalized,minutes * 60,res.locals.adminUserId,res.locals.adminEmail,note.trim()]);
      const prior = await client.query<{ user_id: string; minutes: number; admin_id: string; note: string }>(
        "SELECT user_id,minutes,admin_id,note FROM translation_promo_grants WHERE id=$1", [id]);
      const row = prior.rows[0]!;
      if (row.user_id !== user.id || row.minutes !== minutes * 60 || row.admin_id !== res.locals.adminUserId || row.note !== note.trim()) {
        throw new Error("A different grant already uses this ID.");
      }
    });
    res.json({ granted: true, minutes: minutes * 60, unit_version: 2, promo: true, expiresInDays: 30 });
  } catch { res.status(503).json({ error: "The grant could not be confirmed. Retry the same grant; it will not be added twice." }); }
});
router.get("/jobs", async (_req, res) => {
  try {
    const response = await workerFetch("/admin/jobs", {
      headers: { ...workerHeaders(res.locals.adminUserId), "x-translation-admin-access": "1" },
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error("Worker unavailable");
    res.json(await response.json());
  } catch { res.status(503).json({ error: "Job transcripts are temporarily unavailable." }); }
});
export default router;
router.post("/tester-codes", async (req, res) => {
  try {
    const { id, code, maxUses } = req.body ?? {};
    if (typeof id !== "string" || typeof code !== "string") { res.status(400).json({ error: "Code and request ID required." }); return; }
    res.json(await issueTesterCode(id,code,maxUses,res.locals.adminUserId,res.locals.adminEmail));
  } catch (error) {
    res.status((error as {statusCode?:number}).statusCode ?? 503).json({ error: error instanceof Error ? error.message : "Code creation failed." });
  }
});
