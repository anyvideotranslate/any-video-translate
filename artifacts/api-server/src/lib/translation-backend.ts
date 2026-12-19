import { spawn, type ChildProcess } from "node:child_process";
import path from "node:path";
import { logger } from "./logger";
import { waitForTranslationBackend, type TranslationWorkerIdentity } from "./translation-backend-readiness";
import { startupInstanceId, startupState } from "./startup-state";
import { isRemoteWorkerMode } from "./worker-client";
export type { TranslationWorkerIdentity } from "./translation-backend-readiness";

const backendPort = Number(process.env.TRANSLATION_BACKEND_PORT || "5000");
let activeBackend: ChildProcess | null = null;
let stopping = false;
function shutdown() {
  stopping = true;
  startupState.invalidate();
  if (!activeBackend) { process.exit(0); }
  activeBackend.kill("SIGTERM");
  setTimeout(() => {
    activeBackend?.kill("SIGKILL");
    process.exit(0);
  }, 1500).unref();
}
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);

export async function startTranslationBackend(
  billingPort = Number(process.env.PORT),
  onUnavailable: (error: Error) => void = () => {},
): Promise<TranslationWorkerIdentity | null> {
  if (isRemoteWorkerMode() || process.env.NODE_ENV !== "production") return null;
  if (!Number.isInteger(backendPort) || backendPort < 1 || backendPort > 65535) {
    throw new Error("Invalid TRANSLATION_BACKEND_PORT.");
  }

  if (!activeBackend || activeBackend.exitCode !== null || activeBackend.signalCode !== null) {
    const root = process.cwd();
    const backend = spawn("python3", ["main.py"], {
    cwd: path.join(root, "services/translation-worker"),
    env: {
      ...process.env,
      HOST: "127.0.0.1",
      PORT: String(backendPort),
      API_SERVER_PORT: String(billingPort),
      STARTUP_INSTANCE_ID: startupInstanceId,
      PYTHONPATH: path.join(root, "artifacts/api-server/python-deps"),
    },
    stdio: "inherit",
    });
    activeBackend = backend;
  backend.on("error", (error) => {
    activeBackend = null;
    logger.error({ err: error, errorMessage: error.message, timestamp: new Date().toISOString() }, "Translation backend failed to start; startup remains blocked");
    onUnavailable(error);
  });
  backend.on("exit", (code, signal) => {
    if (activeBackend !== backend) return;
    activeBackend = null;
    if (stopping) { process.exit(0); }
    const error = new Error(`Translation backend exited (code=${code}, signal=${signal})`);
    logger.error({ err: error, errorMessage: error.message, timestamp: new Date().toISOString() }, "Translation backend exited; retrying initialization");
    onUnavailable(error);
  });
  }
  const backend = activeBackend;
  if (!backend) throw new Error("Translation backend could not be spawned.");

  try {
    logger.info("Starting translation backend; waiting up to 180 seconds for readiness");
    const generation = await waitForTranslationBackend(backend, backendPort, {
      onWaiting: ({ elapsedMs, attempts, lastError }) => {
        logger.info({ elapsedMs, attempts, error: lastError }, "Waiting for translation backend readiness");
      },
    });
    logger.info("Translation backend is ready");
    process.env.TRANSLATION_BACKEND_URL = `http://127.0.0.1:${backendPort}`;
    return generation;
  } catch (error) {
    // Preserve a living worker while its own model/storage retry continues.
    // The API startup loop remains gated and retries this bounded probe.
    throw error;
  }
}
