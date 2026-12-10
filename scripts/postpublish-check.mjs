import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const MAX_METADATA_AGE_MS = 15 * 60 * 1000;
// Reuse one synthetic device claim, never a customer's device or account.
const SMOKE_DEVICE = "avt-postpublish-smoke-v1";

function originOf(value) {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password ||
      url.search || url.hash || url.pathname !== "/" ||
      url.hostname.endsWith(".replit.dev") ||
      ["localhost", "127.0.0.1", "::1", "[::1]"].includes(url.hostname)) {
    throw new Error("Deployment metadata must contain a published HTTPS origin, not a development URL.");
  }
  return url.origin;
}

function redirectDestination(value, base) {
  try {
    const url = new URL(value, base);
    // Protection redirects can contain signed query parameters: never log them.
    return `${url.origin}${url.pathname}`;
  } catch {
    return "(invalid Location header)";
  }
}

export async function checkPublished({ snapshot, androidApiBase, fetchImpl = fetch, now = Date.now(), log = console.log }) {
  const fetchedAt = Date.parse(snapshot?.fetchedAt);
  if (!Number.isFinite(fetchedAt) || now - fetchedAt > MAX_METADATA_AGE_MS || fetchedAt > now + 60000) {
    throw new Error("Deployment metadata is missing or stale. Refresh getDeploymentInfo() after publishing (snapshot expires after 15 minutes).");
  }
  const info = snapshot.deployment;
  if (info?.success !== true) throw new Error("Deployment status is unavailable; refresh metadata and retry. Do not guess a URL.");
  if (info.isDeployed !== true) throw new Error("No active published deployment. Publish first, then refresh metadata.");
  const origin = originOf(info.primaryUrl);
  log(`Published API: ${origin}`);
  const faults = [];
  if (info.deploymentType !== "vm") faults.push(`Stateful target mismatch: expected vm, got ${info.deploymentType || "unknown"}. Upload intents and queues need the always-on VM; check Publishing settings and republish.`);
  if (info.visibility !== "public") faults.push(`Visibility mismatch: expected public, got ${info.visibility || "unknown"}. Android callers must reach health without a protection-bypass token.`);
  if (info.hasSuccessfulBuild !== true) faults.push("Current published build is not successful; the URL may serve an older build. Check publishing logs.");
  if (androidApiBase !== `${origin}/api/translation`) faults.push("Android standalone-test API base does not match deployment metadata. Update the build profile from the verified primaryUrl before building the APK.");
  for (const fault of faults) log(`FAIL: ${fault}`);

  async function call(path, { method = "GET", headers = {}, body } = {}) {
    let response;
    try {
      response = await fetchImpl(origin + path, {
        method, headers, body, redirect: "manual",
        credentials: "omit", cache: "no-store", signal: AbortSignal.timeout(15000),
      });
    } catch {
      throw new Error(`${method} ${path}: network/TLS error or 15-second timeout. Check the published server and publishing logs.`);
    }
    if (response.status >= 300 && response.status < 400) {
      throw new Error(`${method} ${path}: HTTP ${response.status} redirect to ${redirectDestination(response.headers.get("location"), origin)}. Possible sharing/access gate or incorrect route; redirects are not followed.`);
    }
    if (response.status === 502) throw new Error(`${method} ${path}: HTTP 502. The published gateway or translation worker is unavailable; check publishing logs.`);
    if (response.status !== 200) {
      throw new Error(`${method} ${path}: expected HTTP 200, got ${response.status}.${response.status === 401 || response.status === 403 ? " Access was denied; check public visibility and deployed API authentication." : response.status === 429 ? " Trial admission limit reached; retry after its reset, do not bypass the safeguard." : ""}`);
    }
    try {
      return await response.json();
    } catch {
      throw new Error(`${method} ${path}: HTTP 200 did not contain API JSON (possible login page or wrong deployment).`);
    }
  }

  try {
    // Intentionally no authorization, guest token, cookies or bypass headers.
    const health = await call("/api/translation/health");
    if (health.status !== "ok" || health.ffmpeg_installed !== true ||
        health.durable_storage !== true || !health.api_keys ||
        Object.keys(health.api_keys).length === 0 ||
        !Object.values(health.api_keys).every(value => value === true)) {
      throw new Error("Translation health returned 200 but worker readiness, FFmpeg, durable storage, or provider configuration is unhealthy. No providers were invoked.");
    }
    log("PASS: unauthenticated translation health returned HTTP 200 and a ready worker.");
  } catch (error) {
    faults.push(error.message);
    log(`FAIL: ${error.message}`);
  }
  // Do not mutate a known-private, wrong-target, stale-build or unhealthy deployment.
  if (faults.length) throw new Error("Published smoke check failed before reservation. Resolve the failures above, republish if needed, then refresh metadata and retry.");

  log("Preparing the reusable synthetic guest session (no media or paid provider requests).");
  const session = await call("/api/guest/session", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ deviceId: SMOKE_DEVICE }),
  });
  if (typeof session.token !== "string" || !session.token.startsWith("avtguest.")) {
    throw new Error("Guest session did not return a valid guest token; cannot safely test upload-intent ownership.");
  }
  const headers = { "x-guest-token": session.token };
  const intent = await call("/api/translation/upload-intents", { method: "POST", headers });
  if (!/^[a-f0-9]{32}$/.test(intent.upload_id ?? "")) {
    throw new Error("Reservation returned an invalid upload_id; cancellation cannot be confirmed. No translation was submitted.");
  }
  log("PASS: upload intent reserved; cancelling immediately.");
  try {
    const cancelled = await call(`/api/translation/upload-intents/${intent.upload_id}`, { method: "DELETE", headers });
    if (cancelled.cancelled !== true || cancelled.completed === true) throw new Error("Cancellation was not acknowledged as cancelled.");
  } catch (error) {
    throw new Error(`${error.message} Reservation ${intent.upload_id} may remain until expiry; no media/job was submitted. Check worker continuity (intent state must stay on the same VM).`);
  }
  log("PASS: upload intent cancellation acknowledged. Published API smoke check passed; no media uploaded, translation submitted, or paid provider invoked.");
  log("This does not prove Android device access, native uploads, or successful dubbing.");
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length !== 2 || args[0] !== "--metadata") {
    throw new Error("Usage: pnpm check:published --metadata <snapshot.json>. Obtain fresh metadata using getDeploymentInfo(); see scripts/POSTPUBLISH.md. Raw URL overrides are deliberately unsupported.");
  }
  const snapshot = JSON.parse(await readFile(args[1], "utf8"));
  const eas = JSON.parse(await readFile(new URL("../artifacts/blank-expo-app/eas.json", import.meta.url), "utf8"));
  await checkPublished({ snapshot, androidApiBase: eas.build["standalone-test"].env.EXPO_PUBLIC_TRANSLATION_API_BASE });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error(`FAIL: ${error.message}`);
    process.exitCode = 1;
  });
}
