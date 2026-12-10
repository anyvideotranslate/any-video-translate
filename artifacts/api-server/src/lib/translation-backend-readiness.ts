import type { ChildProcess } from "node:child_process";
import { performance } from "node:perf_hooks";

// Leave room inside the deployment's overall startup window for account and
// billing initialization. This is a deadline, not a count of polling attempts.
export const TRANSLATION_BACKEND_STARTUP_TIMEOUT_MS = 180_000;

export type BackendStatus = {
  ffmpeg_installed: boolean;
  api_keys: Record<string, boolean>;
  worker_generation: string;
  worker_started_at: string;
  durable_storage: boolean;
  gender_model_ready: boolean;
  resources_ready: boolean;
  billing_ready: boolean;
};

export function resourcesReady(status: unknown): status is BackendStatus {
  if (!status || typeof status !== "object") return false;
  const s = status as Partial<BackendStatus>;
  return s.gender_model_ready === true && s.resources_ready === true &&
    s.durable_storage === true && s.ffmpeg_installed === true &&
    typeof s.api_keys === "object" && s.api_keys !== null &&
    Object.values(s.api_keys).length > 0 && Object.values(s.api_keys).every(v => v === true);
}

export type TranslationWorkerIdentity = {
  generation: string;
  startedAt: string;
};

type ReadinessOptions = {
  timeoutMs?: number;
  now?: () => number;
  sleep?: (milliseconds: number) => Promise<void>;
  fetchHealth?: typeof fetch;
  onWaiting?: (status: {
    elapsedMs: number;
    attempts: number;
    lastError: Error;
  }) => void;
};

export async function waitForTranslationBackend(
  backend: Pick<ChildProcess, "exitCode" | "signalCode">,
  port: number,
  {
    timeoutMs = TRANSLATION_BACKEND_STARTUP_TIMEOUT_MS,
    now = () => performance.now(),
    sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
    fetchHealth = fetch,
    onWaiting,
  }: ReadinessOptions = {},
): Promise<TranslationWorkerIdentity> {
  const startedAt = now();
  const deadline = startedAt + timeoutMs;
  let lastReportedAt = startedAt;
  let attempts = 0;
  let lastError = new Error("No successful translation health response.");

  while (now() < deadline) {
    if (backend.exitCode !== null || backend.signalCode !== null) {
      throw new Error(
        `Translation backend stopped before becoming ready (code=${backend.exitCode}, signal=${backend.signalCode}).`,
      );
    }
    attempts += 1;
    try {
      const remainingMs = Math.max(1, Math.ceil(deadline - now()));
      const response = await fetchHealth(`http://127.0.0.1:${port}/health`, {
        signal: AbortSignal.timeout(Math.min(2000, remainingMs)),
      });
      if (!response.ok) {
        throw new Error(`Translation health returned HTTP ${response.status}.`);
      }
      const status = (await response.json()) as BackendStatus;
      // Fetch's abort signal also bounds reading the response body. Never
      // admit a worker whose response completed after the startup deadline.
      if (now() >= deadline) {
        lastError = new Error("Translation health response completed after the startup deadline.");
        break;
      }
      if (typeof status?.worker_generation !== "string" ||
          !status.worker_generation ||
          !/^\d{1,20}$/.test(status.worker_started_at ?? "")) {
        throw new Error("Translation backend did not report a worker generation.");
      }
      const missing = Object.entries(status.api_keys ?? {})
        .filter(([, configured]) => !configured)
        .map(([key]) => key);
      if (!status.ffmpeg_installed) missing.push("ffmpeg/ffprobe");
      if (!status.durable_storage) missing.push("private translation App Storage bucket");
      if (!status.gender_model_ready) missing.push("loaded and warmed gender model");
      if (!status.resources_ready) missing.push("worker resources");
      if (!Object.keys(status.api_keys ?? {}).length) missing.push("provider configuration");
      if (missing.length) {
        // Explicit configuration failures are fatal, not cold-start retries.
        throw new Error(`Translation backend missing: ${missing.join(", ")}`);
      }
      return {
        generation: status.worker_generation,
        startedAt: status.worker_started_at,
      };
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("Translation backend missing:")) {
        throw error;
      }
      lastError = error instanceof Error ? error : new Error(String(error));
    }
    const elapsedMs = now() - startedAt;
    if (now() - lastReportedAt >= 15_000) {
      onWaiting?.({ elapsedMs: Math.round(elapsedMs), attempts, lastError });
      lastReportedAt = now();
    }
    const remainingMs = deadline - now();
    if (remainingMs > 0) await sleep(Math.min(1000, remainingMs));
  }
  throw new Error(
    `Translation backend did not become ready within ${timeoutMs / 1000} seconds. Last readiness check: ${lastError.message}`,
    { cause: lastError },
  );
}
