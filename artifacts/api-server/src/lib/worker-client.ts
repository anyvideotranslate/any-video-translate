import { createHmac } from "node:crypto";

const METADATA_ID_TOKEN_URL =
  "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/identity";

type CachedToken = { token: string; expiresAt: number };
const tokenCache = new Map<string, CachedToken>();
const inFlightTokens = new Map<string, Promise<string | null>>();

export function isRemoteWorkerMode(): boolean {
  return Boolean(process.env.TRANSLATION_WORKER_URL || process.env.K_SERVICE);
}

export function getWorkerBaseUrl(): string {
  return (
    process.env.TRANSLATION_WORKER_URL ||
    process.env.TRANSLATION_BACKEND_URL ||
    "http://127.0.0.1:5000"
  );
}

export function buildWorkerUrl(path: string): URL {
  return new URL(path, getWorkerBaseUrl());
}

export function workerProxySignature(): string {
  const secret = process.env.SESSION_SECRET;
  if (!secret) throw new Error("SESSION_SECRET is not configured.");
  return createHmac("sha256", secret)
    .update("any-video-translate-internal-gateway-v1")
    .digest("hex");
}

export async function getCloudRunIdToken(audience: string): Promise<string | null> {
  if (!audience.startsWith("https://")) return null;
  const cached = tokenCache.get(audience);
  if (cached && cached.expiresAt > Date.now() + 60_000) {
    return cached.token;
  }
  const existing = inFlightTokens.get(audience);
  if (existing) return existing;

  const task = (async () => {
    try {
      const url = `${METADATA_ID_TOKEN_URL}?audience=${encodeURIComponent(audience)}&format=full`;
      const response = await fetch(url, {
        headers: { "Metadata-Flavor": "Google" },
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) {
        throw new Error(`Metadata server returned HTTP ${response.status} for Cloud Run ID token.`);
      }
      const token = (await response.text()).trim();
      if (!token) throw new Error("Metadata server returned an empty Cloud Run ID token.");
      // Cloud Run ID tokens are valid for 60 minutes; cache for 45 minutes.
      tokenCache.set(audience, { token, expiresAt: Date.now() + 45 * 60_000 });
      return token;
    } finally {
      inFlightTokens.delete(audience);
    }
  })();

  inFlightTokens.set(audience, task);
  return task;
}

export async function workerAuthHeaders(
  extra: Record<string, string> = {},
): Promise<Record<string, string>> {
  const target = new URL(getWorkerBaseUrl());
  const headers: Record<string, string> = {
    "x-translation-proxy-auth": workerProxySignature(),
    ...extra,
  };
  if (target.protocol === "https:") {
    const idToken = await getCloudRunIdToken(target.origin);
    if (idToken) headers.authorization = `Bearer ${idToken}`;
  }
  return headers;
}

export async function workerFetch(
  path: string,
  init: RequestInit & { extraHeaders?: Record<string, string> } = {},
): Promise<Response> {
  const { extraHeaders, headers, ...rest } = init;
  const merged = await workerAuthHeaders({
    ...(headers && !(headers instanceof Headers) && !Array.isArray(headers)
      ? (headers as Record<string, string>)
      : {}),
    ...(extraHeaders ?? {}),
  });
  return fetch(buildWorkerUrl(path), { ...rest, headers: merged });
}
