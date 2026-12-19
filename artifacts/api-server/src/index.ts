import app from "./app";
import express from "express";
import type { AddressInfo } from "node:net";
import { createServer } from "node:http";
import { logger } from "./lib/logger";
import { startTranslationBackend } from "./lib/translation-backend";
import { reconcilePendingCreditOperations, registerTranslationWorkerGeneration } from "./lib/translation-billing";
import { retryAccountDeletions } from "./lib/account-deletion";
import { enforceExistingClerkUsersCannotDeleteSelf } from "./lib/clerk-user-policy";
import { ensureNativeAuthRedirect, shouldRegisterNativeAuthRedirects } from "./lib/native-auth-redirect";
import { startFeedbackEmailSchedule } from "./lib/feedback-email";
import { startProviderAlertDelivery } from "./lib/provider-alerts";
import { initializeRuntimeSettings } from "./lib/runtime-settings";
import internalBillingRouter from "./routes/internal-billing";
import { pool } from "@workspace/db";
import { cpuInformation, initializeUntilReady, startupState, startupInstanceId } from "./lib/startup-state";
import { resourcesReady } from "./lib/translation-backend-readiness";
import { isRemoteWorkerMode } from "./lib/worker-client";

const port = Number(process.env.PORT);
if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new Error("A valid PORT environment variable is required.");

function errorFields(error: unknown) {
  return {
    err: error,
    errorMessage: error instanceof Error ? error.message : String(error),
  };
}

function assertRemoteWorkerConfig() {
  const missing = ["DATABASE_URL", "SESSION_SECRET", "TRANSLATION_WORKER_URL"].filter(
    (name) => !process.env[name]?.trim(),
  );
  if (missing.length > 0) {
    throw new Error(`Missing required API startup environment variable(s): ${missing.join(", ")}`);
  }
}

function step(startupStep: string, details = {}) {
  logger.info({ startupInstanceId, startupStep, timestamp: new Date().toISOString(), ...details }, `Startup: ${startupStep}`);
}

let initializing = false;
let maintenanceStarted = false;
let privateBillingPort = port;

function maintenanceOnce() {
  if (maintenanceStarted) return;
  maintenanceStarted = true;
  const schedule = (name: string, run: () => Promise<unknown>, interval: number) => {
    setInterval(() => {
      if (startupState.ready) void run().catch(error => logger.error(errorFields(error), name));
    }, interval).unref();
  };
  schedule("Credit reconciliation pass failed", reconcilePendingCreditOperations, 30_000);
  schedule("Account deletion retry pass failed", retryAccountDeletions, 30_000);
  if (process.env.CLERK_SECRET_KEY) {
    schedule("Clerk self-deletion policy check failed", enforceExistingClerkUsersCannotDeleteSelf, 6 * 60 * 60_000);
  }
  startFeedbackEmailSchedule();
  startProviderAlertDelivery();
}

function unavailable(error: Error) {
  startupState.invalidate();
  logger.error({ startupInstanceId, ...errorFields(error), timestamp: new Date().toISOString() }, "Startup readiness lost; endpoints blocked");
  void initialize();
}

async function initialize() {
  if (initializing) return;
  initializing = true;
  try {
    await initializeUntilReady(startupState, async () => {
      const remoteWorker = isRemoteWorkerMode();
      let worker = null;
      if (remoteWorker) {
        assertRemoteWorkerConfig();
        await pool.query("SELECT 1");
        step("remote_worker_mode", { workerUrl: process.env.TRANSLATION_WORKER_URL });
      } else {
        worker = await startTranslationBackend(privateBillingPort, unavailable);
        // Development uses the independently managed worker, never starts another.
        if (!worker) {
          const base = process.env.TRANSLATION_BACKEND_URL || "http://127.0.0.1:5000";
          const response = await fetch(`${base}/health`, { signal: AbortSignal.timeout(3000) });
          const health: unknown = await response.json();
          if (!response.ok || !resourcesReady(health)) throw new Error("Development worker resources are not initialized.");
        }
        step("python_ready");
        step("gender_model_loaded");
        step("storage_ready");
      }
      const initialized = await initializeRuntimeSettings();
      if (initialized.welcomeSettingsCreated || initialized.displayPricesCreated) {
        logger.info(initialized, "Initialized missing application settings; existing settings and balances unchanged");
      }
      if (worker) await registerTranslationWorkerGeneration(worker.generation, worker.startedAt);
      if (process.env.CLERK_SECRET_KEY) {
        await enforceExistingClerkUsersCannotDeleteSelf();
        if (shouldRegisterNativeAuthRedirects()) {
          await ensureNativeAuthRedirect();
          logger.info("Final Android and sharetest sign-in callbacks are authorized");
        }
      }
      startupState.databaseReady = true;
      step("database_billing_ready");
      if (remoteWorker) {
        // On Cloud Run, the translation worker is an independent service that may scale to zero.
        // API readiness depends only on the API's own database and configuration.
        return;
      }
      // The private, HMAC-protected channel now permits startup job recovery.
      // Public billing endpoints remain 503 until Python confirms recovery.
      const base = process.env.TRANSLATION_BACKEND_URL || "http://127.0.0.1:5000";
      const deadline = Date.now() + 180_000;
      let recovered = false;
      while (Date.now() < deadline) {
        const response = await fetch(`${base}/health`, { signal: AbortSignal.timeout(3000) });
        const health: unknown = await response.json();
        if (!response.ok || !resourcesReady(health)) throw new Error("Worker lost resource readiness during billing recovery.");
        if (worker && health.worker_generation !== worker.generation) throw new Error("Worker generation changed during billing recovery.");
        if (health.billing_ready === true) { recovered = true; break; }
        await new Promise(resolve => setTimeout(resolve, 1000));
      }
      if (!recovered) throw new Error("Python billing/job recovery did not finish within 180 seconds; retrying.");
    }, (error, attempt) => {
      logger.error({ startupInstanceId, ...errorFields(error), attempt, timestamp: new Date().toISOString() }, "STARTUP FAILED; not ready; retrying initialization");
    });
    step("fully_ready", cpuInformation());
    maintenanceOnce();
  } finally { initializing = false; }
}

// Open public liveness first. No worker, DB or Clerk call precedes listen().
const publicServer = createServer(app);
publicServer.once("listening", () => {
  step("port_open", { port, ...cpuInformation() });
  // No customer endpoints on this listener, and every route retains the
  // existing internal HMAC authentication. Bind only to loopback.
  const recovery = express();
  recovery.use((_req, res, next) => {
    if (startupState.databaseReady) { next(); return; }
    res.status(503).json({ error: "starting, retry shortly" });
  });
  recovery.use(express.json({ limit: "2mb" }));
  recovery.use("/api/internal/billing", internalBillingRouter);
  const privateServer = createServer(recovery);
  privateServer.on("listening", () => {
    privateBillingPort = (privateServer.address() as AddressInfo).port;
    void initialize();
  });
  privateServer.on("error", error => {
    startupState.invalidate();
    logger.error({ startupInstanceId, ...errorFields(error), timestamp: new Date().toISOString() },
      "STARTUP FAILED; private recovery listener unavailable; retrying");
    // Do not initialize or admit traffic without a working recovery channel.
    setTimeout(() => {
      if (privateServer.listening) { void initialize(); return; }
      privateServer.listen(process.env.NODE_ENV === "production" ? 0 : 8082, "127.0.0.1");
    }, 5000).unref();
  });
  privateServer.listen(process.env.NODE_ENV === "production" ? 0 : 8082, "127.0.0.1");
});
publicServer.on("error", error => {
  startupState.invalidate();
  logger.fatal({ startupInstanceId, ...errorFields(error), timestamp: new Date().toISOString() }, "Could not open public HTTP port");
  setTimeout(() => {
    if (!publicServer.listening) publicServer.listen(port, "0.0.0.0");
  }, 5000);
});
publicServer.listen(port, "0.0.0.0");

// Loss of a worker or database after startup closes the public gate again.
let checking = false;
setInterval(() => {
  if (!startupState.ready || checking) return;
  checking = true;
  void (async () => {
    await pool.query("SELECT 1");
    if (isRemoteWorkerMode()) return;
    const base = process.env.TRANSLATION_BACKEND_URL || "http://127.0.0.1:5000";
    const response = await fetch(`${base}/health`, { signal: AbortSignal.timeout(3000) });
    const health: unknown = await response.json();
    if (!response.ok || !resourcesReady(health) || !health.billing_ready) throw new Error("Worker readiness check failed.");
  })().catch(unavailable).finally(() => { checking = false; });
}, 5000).unref();
