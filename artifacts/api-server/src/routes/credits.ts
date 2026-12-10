import { Router, type RequestHandler } from "express";
import { getAuth, clerkClient } from "@clerk/express";
import { logger } from "../lib/logger";
import {
  getCreditBalance,
  grantStarterMinutes,
} from "../lib/translation-billing";
import { revenueCatMinutesCurrencyCode } from "../lib/revenuecat-credits";
import { isAccountActive } from "../lib/account-state";
import { hasOwnerTestingAccess, OWNER_TEST_AVAILABLE_MINUTES } from "../lib/owner-testing";
import { welcomeMinutes } from "../lib/promo-minutes";
import { getMinuteHistory } from "../lib/minute-history";
import { billingConfiguration } from "../lib/billing-units";
import { redeemTesterCode } from "../lib/tester-codes";
import { maintenanceResponse } from "../lib/billing-maintenance";

const router = Router();
router.use((_req, res, next) => { res.setHeader("Cache-Control", "private, no-store"); next(); });
router.use(async (req, res, next) => {
  try {
    const configuration = await billingConfiguration();
    if (configuration.paused && !["GET", "HEAD"].includes(req.method)) { maintenanceResponse(res); return; }
    if (configuration.active && req.headers["x-billing-unit-version"] !== "2") {
      res.status(426).json({ error: "Update the app to read seconds-based balances." }); return;
    }
    next();
  } catch { res.status(503).json({error:"Billing configuration is unavailable."}); }
});
router.get("/settings", async (_req, res) => {
  try {
    const config = await billingConfiguration();
    res.json({ welcomeMinutes: (await welcomeMinutes()) * (config.version === 1 ? 60 : 1), unit_version: 2 });
  }
  catch { res.status(503).json({ error: "Welcome minutes are temporarily unavailable." }); }
});

const requireUser: RequestHandler = async (req, res, next) => {
  const userId = getAuth(req).userId;
  if (!userId) {
    res.status(401).json({ error: "Sign in to access translation minutes." });
    return;
  }
  try {
    if (!(await isAccountActive(userId))) {
      res.status(403).json({ error: "This account is being deleted or has been deleted." });
      return;
    }
  } catch {
    res.status(503).json({ error: "Account access could not be verified." });
    return;
  }
  res.locals.userId = userId;
  next();
};

router.get("/", requireUser, async (_req, res) => {
  try {
    const credits = await getCreditBalance(res.locals.userId as string);
    res.json({ ...credits, currencyCode: revenueCatMinutesCurrencyCode });
  } catch (error) {
    logger.error({ error }, "Could not load RevenueCat translation credit balance");
    res.status(503).json({ error: "Minutes are temporarily unavailable. Please try again." });
  }
});

router.get("/history", requireUser, async (_req, res) => {
  try { res.json(await getMinuteHistory(res.locals.userId as string)); }
  catch { res.status(503).json({ error: "Minutes history is temporarily unavailable. Please try again." }); }
});

router.post("/purchase-confirmed", requireUser, async (_req,res) => {
  try {
    const {hasRevenueCatPurchase}=await import("../lib/revenuecat-credits");
    // A client checkout callback is a request to verify, not proof of payment.
    const paid=await hasRevenueCatPurchase(res.locals.userId,{forceRefresh:true});
    res.json({paid});
  } catch { res.status(503).json({error:"Your purchase eligibility could not be verified yet."}); }
});

router.post("/web-starter", requireUser, async (_req, res) => {
  const userId = res.locals.userId as string;
  try {
    // The same user_id primary key and idempotency key as Android. The server
    // owns this account-only identifier; no browser installation ID is accepted.
    if (!(await hasOwnerTestingAccess(userId))) await grantStarterMinutes(userId, `web-account:${userId}`);
    res.json({ ...(await getCreditBalance(userId)), currencyCode: revenueCatMinutesCurrencyCode });
  } catch {
    res.status(503).json({ error: "Starter minutes could not be checked. Please try again." });
  }
});

const startStarterGrant: RequestHandler = async (req, res) => {
  const userId = res.locals.userId as string;
  const deviceId = typeof req.body?.deviceId === "string" ? req.body.deviceId : "";
  if (!deviceId.trim()) {
    res.status(400).json({ error: "An Android device ID is required before starter minutes can be granted." });
    return;
  }
  try {
    if (await hasOwnerTestingAccess(userId)) {
      // Do not create a RevenueCat customer or consume a device starter claim.
      res.json({
        granted: false, balance: 0, reserved: 0,
        available: OWNER_TEST_AVAILABLE_MINUTES, unlimited: true,
        currencyCode: revenueCatMinutesCurrencyCode,
      });
      return;
    }
    const grant = await grantStarterMinutes(userId, deviceId);
    res.json({
      ...grant,
      currencyCode: revenueCatMinutesCurrencyCode,
    });
  } catch (error) {
    logger.error({ error, userId }, "Could not grant starter translation credits");
    const message = error instanceof Error ? error.message.replace(/\bcredits\b/gi, "minutes") : "Starter minutes are temporarily unavailable.";
    const statusCode = typeof error === "object" && error !== null &&
      "statusCode" in error && typeof error.statusCode === "number"
      ? error.statusCode
      : message.includes("already been claimed") ? 409 : 503;
    res.status(statusCode).json({ error: message });
  }
};

router.post("/", requireUser, startStarterGrant);
router.post("/grant", requireUser, startStarterGrant);
router.post("/starter", requireUser, startStarterGrant);
router.post("/redeem-tester", requireUser, async (req, res) => {
  if (req.body?.expectedUserId && req.body.expectedUserId !== res.locals.userId) {
    res.status(409).json({error:"Your account changed. Reopen Minutes to redeem the code."});return;
  }
  try {
    const userId = res.locals.userId as string;
    const user = await clerkClient.users.getUser(userId);
    const email = user.primaryEmailAddress;
    if (user.banned || user.locked || email?.verification?.status !== "verified") {
      res.status(403).json({ error: "Verify your primary email before redeeming a tester code." }); return;
    }
    if (typeof req.body?.code !== "string") { res.status(400).json({ error: "Enter a tester code." }); return; }
    res.json({ ...await redeemTesterCode(userId,email.emailAddress,req.body.code),
      ...await getCreditBalance(userId) });
  } catch (error) {
    const status = (error as { statusCode?: number }).statusCode ?? 503;
    res.status(status).json({ error: error instanceof Error ? error.message : "Tester code could not be checked." });
  }
});

export default router;