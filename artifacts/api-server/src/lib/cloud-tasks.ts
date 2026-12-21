import { getWorkerBaseUrl, workerProxySignature } from "./worker-client";
import { logger } from "./logger";

const METADATA_ACCESS_TOKEN_URL =
  "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token";

type CachedAccessToken = { token: string; expiresAt: number };
let cachedAccessToken: CachedAccessToken | null = null;
let inFlightAccessToken: Promise<string> | null = null;

export function isCloudTasksEnabled(): boolean {
  return Boolean(
    process.env.CLOUD_TASKS_QUEUE?.trim() &&
      process.env.GOOGLE_CLOUD_PROJECT?.trim() &&
      process.env.TRANSLATION_WORKER_URL?.trim(),
  );
}

async function getGcpAccessToken(): Promise<string> {
  if (cachedAccessToken && cachedAccessToken.expiresAt > Date.now() + 60_000) {
    return cachedAccessToken.token;
  }
  if (inFlightAccessToken) return inFlightAccessToken;

  inFlightAccessToken = (async () => {
    try {
      const response = await fetch(METADATA_ACCESS_TOKEN_URL, {
        headers: { "Metadata-Flavor": "Google" },
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) {
        throw new Error(`Metadata server returned HTTP ${response.status} for GCP access token.`);
      }
      const data = (await response.json()) as { access_token?: string; expires_in?: number };
      if (!data.access_token) {
        throw new Error("Metadata server returned an empty GCP access token.");
      }
      const ttlMs = Math.max(60, (data.expires_in ?? 3000) - 300) * 1000;
      cachedAccessToken = { token: data.access_token, expiresAt: Date.now() + ttlMs };
      return data.access_token;
    } finally {
      inFlightAccessToken = null;
    }
  })();

  return inFlightAccessToken;
}

export async function enqueueTranslationJobTask(jobId: string): Promise<{ taskName: string }> {
  const project = process.env.GOOGLE_CLOUD_PROJECT?.trim();
  const location = process.env.CLOUD_TASKS_LOCATION?.trim() || "asia-south1";
  const queue = process.env.CLOUD_TASKS_QUEUE?.trim();
  const serviceAccountEmail =
    process.env.CLOUD_TASKS_SERVICE_ACCOUNT?.trim() ||
    (project ? `avt-runtime@${project}.iam.gserviceaccount.com` : "");
  const workerBase = getWorkerBaseUrl().replace(/\/+$/, "");

  if (!project || !queue || !serviceAccountEmail || !workerBase.startsWith("https://")) {
    throw new Error("Cloud Tasks dispatch is not fully configured.");
  }

  const workerOrigin = new URL(workerBase).origin;
  const targetUrl = `${workerBase}/internal/tasks/run-job`;
  const accessToken = await getGcpAccessToken();
  const bodyB64 = Buffer.from(JSON.stringify({ jobId }), "utf8").toString("base64");

  const apiUrl = `https://cloudtasks.googleapis.com/v2/projects/${encodeURIComponent(project)}/locations/${encodeURIComponent(location)}/queues/${encodeURIComponent(queue)}/tasks`;

  const response = await fetch(apiUrl, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      task: {
        dispatchDeadline: "1800s",
        httpRequest: {
          httpMethod: "POST",
          url: targetUrl,
          headers: {
            "Content-Type": "application/json",
            "x-translation-proxy-auth": workerProxySignature(),
          },
          body: bodyB64,
          oidcToken: {
            serviceAccountEmail,
            audience: workerOrigin,
          },
        },
      },
    }),
    signal: AbortSignal.timeout(15_000),
  });

  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    logger.error({ status: response.status, detail, jobId }, "Failed to enqueue Cloud Tasks translation job");
    throw new Error(`Cloud Tasks enqueue failed with HTTP ${response.status}.`);
  }

  const created = (await response.json()) as { name?: string };
  const taskName = created.name ?? "";
  logger.info({ jobId, taskName, queue, location }, "Enqueued translation job in Cloud Tasks");
  return { taskName };
}
