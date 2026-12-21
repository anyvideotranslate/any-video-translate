import { Router } from "express";
import { claimGuestTrial, issueGuestToken, verifyGuestToken, returningGuestIdentity, guestTokenWasTransferred } from "../lib/guest-access";
import { getCreditBalance } from "../lib/translation-billing";
import { logger } from "../lib/logger";
import { pool } from "@workspace/db";
import { safeGetUserId } from "../lib/safe-auth";
import { guestTransferOwner, transferGuest, transferConfirmation } from "../lib/guest-transfer";

const router = Router();
// Issuance has no provider cost, but bound anonymous database writes too.
// Deliberately don't trust caller-supplied forwarded IPs.
const windows = new Map<string, { until: number; count: number }>();
router.post("/session", async (req, res) => {
  const now = Date.now();
  for (const [key, value] of windows) if (value.until <= now) windows.delete(key);
  const key = req.socket.remoteAddress ?? "unknown";
  const window = windows.get(key) ?? { until: now + 3600000, count: 0 };
  if (window.count >= 60 || windows.size > 10000) {
    res.setHeader("Retry-After", "3600");
    res.status(429).json({ error: "Guest trial setup is busy. Please try again later." });
    return;
  }
  window.count++;
  windows.set(key, window);
  try {
    const deviceId = typeof req.body?.deviceId === "string" ? req.body.deviceId.trim() : "";
    // Sign-in must never trigger a new device gift.
    if (safeGetUserId(req)) {
      res.status(409).json({ error: "You are signed in. Use your account balance." }); return;
    }
    const { id, giftGranted } = await claimGuestTrial(deviceId);
    const trialTransferred = !!(await guestTransferOwner(id));
    if (trialTransferred && req.body?.allowTransferred !== true) {
      res.status(409).json({ error: "Your trial and videos are in your account. Sign in to continue.", code: "guest_transferred" }); return;
    }
    res.setHeader("Cache-Control", "no-store");
    const claim = await pool.query("SELECT granted_minutes FROM translation_starter_grants WHERE user_id=$1", [id]);
    // Never reissue access to the transferred guest's Library or account funds.
    // This separate identity has no starter grant and cannot receive a new gift.
    const sessionId = trialTransferred ? returningGuestIdentity(id) : id;
    res.json({ token: issueGuestToken(sessionId, Date.now(), trialTransferred), giftGranted: giftGranted && !trialTransferred,
      trialTransferred, ...(await getCreditBalance(sessionId)), trialMinutes: trialTransferred ? 0 : claim.rows[0]?.granted_minutes ?? 0 });
  } catch (error) {
    logger.error("Guest trial setup failed");
    res.status((error as { statusCode?: number }).statusCode ?? 503)
      .json({ error: "Guest trial could not be prepared. Please try again." });
  }
});
router.get("/credits", async (req, res) => {
  const id = verifyGuestToken(req.header("x-guest-token"));
  if (!id) {
    res.status(401).json({ error: "Your guest session could not be verified." });
    return;
  }
  try {
    const trialTransferred = guestTokenWasTransferred(req.header("x-guest-token")) || !!(await guestTransferOwner(id));
    res.setHeader("Cache-Control", "no-store");
    res.json({ ...(await getCreditBalance(id)), trialTransferred });
  } catch {
    res.status(503).json({ error: "Guest trial balance is temporarily unavailable." });
  }
});
router.post("/transfer", async (req, res) => {
  const userId = safeGetUserId(req);
  const guestId = verifyGuestToken(req.header("x-guest-token"));
  res.setHeader("Cache-Control", "no-store");
  if (!userId || !guestId) {
    res.status(401).json({ error: "Sign in and verify your guest trial to transfer it." }); return;
  }
  try {
    const result = await transferGuest(guestId, userId);
    res.json({ ...result, message: transferConfirmation(result.seconds) });
  } catch (error) {
    res.status((error as { statusCode?: number }).statusCode ?? 503)
      .json({ error: (error as { statusCode?: number }).statusCode ? (error as Error).message : "Your guest balance and videos could not be moved. They have not been discarded. Please retry." });
  }
});
export default router;
