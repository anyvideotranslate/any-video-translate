import express, { type Express } from "express";
import cors from "cors";
import pinoHttp from "pino-http";
import { clerkMiddleware, getAuth } from "@clerk/express";
import { safeGetUserId } from "./lib/safe-auth";
import router from "./routes";
import { translationProxy } from "./routes/translation-proxy";
import guestRouter from "./routes/guest";
import authDiagnosticsRouter from "./routes/auth-diagnostics";
import { guestTransferOwner } from "./lib/guest-transfer";
import { verifyGuestToken } from "./lib/guest-access";
import { logger } from "./lib/logger";
import creditsRouter from "./routes/credits";
import internalBillingRouter from "./routes/internal-billing";
import internalSchedulerRouter from "./routes/internal-scheduler";
import accountRouter from "./routes/account";
import adminRouter from "./routes/admin";
import translationFeedbackRouter from "./routes/translation-feedback";
import webTranslatorRouter from "./routes/web-translator";
import { getAccountLifecycleStatus, isAccountActive } from "./lib/account-state";
import { enforceClerkUserCannotDeleteSelf } from "./lib/clerk-user-policy";
import { publishableKeyFromHost } from "@clerk/shared/keys";
import { CLERK_PROXY_PATH, NETLIFY_CLERK_PROXY_PATH, NETLIFY_WEB_ORIGIN, clerkProxyMiddleware, getClerkProxyHost } from "./middlewares/clerkProxyMiddleware";
import { startupGate, startupState } from "./lib/startup-state";
import { billingMaintenanceGate, billingStatus } from "./lib/billing-maintenance";
import { responseDiagnostics } from "./middlewares/responseDiagnostics";

const app: Express = express();
app.use(responseDiagnostics);

// Public client configuration, never a secret key. Only the unpublished worker
// exposes this bootstrap; production cannot be used as a test-build fallback.
app.get("/api/android-test-config", (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const key = process.env.CLERK_PUBLISHABLE_KEY;
  if (process.env.NODE_ENV !== "development" || !key?.startsWith("pk_test_")) {
    res.sendStatus(404); return;
  }
  res.json({ environment: "development", clerkPublishableKey: key });
});

// Redirect before Clerk sees the www host: one canonical origin and tenant.
app.use((req, res, next) => {
  const incomingHost = String(req.headers["x-forwarded-host"] ?? req.headers.host ?? "").split(",")[0].trim().toLowerCase().split(":")[0];
  if (incomingHost === "www.anyvideotranslate.com") {
    const url = new URL(req.originalUrl, "https://anyvideotranslate.com");
    res.redirect(308, "https://anyvideotranslate.com" + url.pathname + url.search);
    return;
  }
  res.setHeader("X-Robots-Tag", "noindex, nofollow");
  next();
});

// Liveness is independent of readiness and must not invoke Clerk or the DB.
app.get("/api/healthz", (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json({ status: "ok", ready: startupState.ready });
});
// Public availability reads have no identity, balances or provider side effects.
app.get("/api/billing/status", billingStatus);
// Reject uploads before parsing their bodies or invoking Clerk/provider code.
app.use("/api", billingMaintenanceGate);
// Clerk's proxy is independent of Python readiness. A billing upgrade must
// never turn its handshake/scripts into startup 503s.
app.use(CLERK_PROXY_PATH, clerkProxyMiddleware());
app.use(NETLIFY_CLERK_PROXY_PATH, clerkProxyMiddleware(NETLIFY_WEB_ORIGIN));
// Waits for readiness itself, so a cold start still completes the pass.
app.use("/api/internal/scheduler", internalSchedulerRouter);
// Before authentication, uploads, billing, cost checks or account mutations.
app.use("/api", (req, res, next) => {
  if (["GET", "HEAD"].includes(req.method) && ["/pricing", "/languages"].includes(req.path)) {
    next(); return;
  }
  startupGate(startupState)(req, res, next);
});

app.use(
  pinoHttp({
    logger,
    serializers: {
      req(req) {
        return {
          id: req.id,
          method: req.method,
          url: req.url?.split("?")[0],
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  }),
);
app.use(cors({ exposedHeaders: [
  "X-AVT-Request-ID", "X-AVT-Server-Instance-ID", "X-AVT-Server-Started-At",
  "X-AVT-Worker-Instance-ID", "X-AVT-Worker-Started-At",
] }));
app.use(express.json({ limit: "2mb" }));
app.use(express.urlencoded({ extended: true }));
if (process.env.CLERK_SECRET_KEY) {
  app.use(clerkMiddleware((req) => ({
    publishableKey: publishableKeyFromHost(
      getClerkProxyHost(req) ?? "",
      process.env.CLERK_PUBLISHABLE_KEY,
    ),
  })));
}

// Admin requests have their own verified-owner/lifecycle checks and durable
// audit gate, including denied requests; do not intercept them beforehand.
app.use("/api/admin", adminRouter);
app.use("/api", async (req, res, next) => {
  if (!process.env.CLERK_SECRET_KEY) {
    next();
    return;
  }
  const userId = getAuth(req).userId;
  if (!userId) {
    next();
    return;
  }
  try {
    const lifecycleStatus = await getAccountLifecycleStatus(userId);
    const accountEndpoint = req.path === "/account" || req.path.startsWith("/account/");
    if (lifecycleStatus) {
      if (accountEndpoint) {
        next();
      } else {
        res.status(403).json({ error: "This account is being deleted or has been deleted." });
      }
      return;
    }
    await enforceClerkUserCannotDeleteSelf(userId);
    next();
  } catch (error) {
    logger.error({ error }, "Could not enforce account self-deletion policy.");
    res.status(503).json({ error: "Account access could not be verified." });
  }
});

app.use("/api/internal/billing", internalBillingRouter);
app.use("/api/account", accountRouter);
app.use("/api/credits", creditsRouter);
app.use("/api/web", webTranslatorRouter);
app.use("/api/guest", guestRouter);
app.use("/api/auth-diagnostics", authDiagnosticsRouter);
app.use("/api/translation", async (req, res, next) => {
  const userId = safeGetUserId(req);
  if (!userId) {
    const guestId = verifyGuestToken(req.header("x-guest-token"));
    if (guestId) {
      try {
        if (await guestTransferOwner(guestId)) {
          res.status(409).json({ code: "guest_transferred", detail: "Your free minutes and videos are now in your account. Sign in to continue." }); return;
        }
        res.locals.guestId = guestId;
      } catch {
        res.status(503).json({ detail: "Guest access could not be verified." }); return;
      }
    }
    next();
    return;
  }
  try {
    if (!(await isAccountActive(userId))) {
      res.status(403).json({ error: "This account is being deleted or has been deleted." });
      return;
    }
    next();
  } catch {
    res.status(503).json({ error: "Account access could not be verified." });
  }
});
app.use("/api/translation", translationFeedbackRouter);
app.use("/api/translation", translationProxy);
app.use("/api", router);

export default app;
