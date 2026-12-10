import type { RequestHandler } from "express";
import { availableParallelism, cpus } from "node:os";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";

// Differentiate replacement VMs even when hostname and PID are reused.
export const startupInstanceId = randomUUID();
export const startupStartedAt = new Date().toISOString();

export function cpuInformation() {
  let quotaVcpus: number | null = null;
  try {
    const [quota, period] = readFileSync("/sys/fs/cgroup/cpu.max", "utf8").trim().split(/\s+/);
    if (quota !== "max") quotaVcpus = Number(quota) / Number(period);
  } catch {
    try {
      const quota = Number(readFileSync("/sys/fs/cgroup/cpu/cpu.cfs_quota_us", "utf8"));
      const period = Number(readFileSync("/sys/fs/cgroup/cpu/cpu.cfs_period_us", "utf8"));
      if (quota > 0 && period > 0) quotaVcpus = quota / period;
    } catch { /* Some VMs expose no container CPU quota. */ }
  }
  return { cpuCount: cpus().length, availableCpuThreads: availableParallelism(), quotaVcpus };
}

export class StartupState {
  ready = false;
  databaseReady = false;
  revision = 0;

  invalidate() {
    this.ready = false;
    this.databaseReady = false;
    this.revision++;
  }

  complete(revision: number) {
    if (revision !== this.revision) throw new Error("Worker changed during initialization; retrying startup.");
    if (!this.databaseReady) throw new Error("Database/billing initialization has not completed.");
    this.ready = true;
  }
}

export const startupState = new StartupState();

export function startupGate(state: StartupState): RequestHandler {
  return (_req, res, next) => {
    if (state.ready) { next(); return; }
    res.setHeader("Retry-After", "5");
    res.setHeader("Cache-Control", "no-store");
    res.status(503).json({ error: "starting, retry shortly" });
  };
}

export async function initializeUntilReady(
  state: StartupState,
  initialize: () => Promise<void>,
  onError: (error: unknown, attempt: number) => void,
  sleep: (ms: number) => Promise<void> = ms => new Promise(resolve => setTimeout(resolve, ms)),
) {
  let attempt = 0;
  while (!state.ready) {
    const revision = state.revision;
    try {
      attempt++;
      await initialize();
      state.complete(revision);
    } catch (error) {
      state.invalidate();
      onError(error, attempt);
      await sleep(Math.min(30_000, 2_000 * attempt));
    }
  }
}
