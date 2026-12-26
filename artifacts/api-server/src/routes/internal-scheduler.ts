import { Router } from "express";
import { verifyGoogleIdToken } from "../lib/google-oidc";
import { logger } from "../lib/logger";
import { startupState } from "../lib/startup-state";
import { reconcilePendingCreditOperations } from "../lib/translation-billing";

export const SCHEDULER_AUDIENCE = "avt-reconciler";
const router = Router();

// Cloud Run ingress is public, so the Google identity is verified here.
router.post("/reconcile", async (req, res) => {
  const email = process.env.SCHEDULER_SERVICE_ACCOUNT?.trim();
  if (!email) { res.sendStatus(404); return; }
  const token = /^Bearer (.+)$/.exec(req.header("authorization") ?? "")?.[1];
  try {
    if (!token || !(await verifyGoogleIdToken(token, { audience: SCHEDULER_AUDIENCE, email }))) {
      res.status(403).json({ error: "Scheduler authentication required." }); return;
    }
    // A scheduled call may be what cold-starts this instance.
    for (let waited = 0; !startupState.ready && waited < 30_000; waited += 500) {
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    if (!startupState.ready) { res.status(503).json({ error: "starting, retry shortly" }); return; }
    const result = await reconcilePendingCreditOperations();
    logger.info(result, "Scheduled credit reconciliation finished");
    res.json(result);
  } catch (error) {
    logger.error({ err: error }, "Scheduled credit reconciliation failed");
    res.status(503).json({ error: "Reconciliation failed." });
  }
});

export default router;
