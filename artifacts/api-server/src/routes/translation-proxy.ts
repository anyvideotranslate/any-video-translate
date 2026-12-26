import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { buildWorkerUrl, getCloudRunIdToken } from "../lib/worker-client";
import { enqueueTranslationJobTask, isCloudTasksEnabled } from "../lib/cloud-tasks";
import { releaseMinutes } from "../lib/translation-billing";
import { createHmac } from "node:crypto";
import { safeGetUserId } from "../lib/safe-auth";
import type { RequestHandler } from "express";
import { logger } from "../lib/logger";
import { translationPriority } from "../lib/translation-priority";
import { isGuestIdentity } from "../lib/guest-access";
import { transferredGuestIds } from "../lib/guest-transfer";
import { lapsedJobStatus } from "../lib/lapsed-job";
import {
  releaseTranslationTestAdmission,
  reserveTranslationTestAdmission,
  secondsUntilNextUtcDay,
  hasTrialTesterAccess, trialDevice,
} from "../lib/translation-test-quota";

// Same 500 MiB media ceiling for web/native and guests/accounts.
// Guest duration remains five minutes; account duration remains thirty.
const MAX_TEST_UPLOAD_BODY_BYTES = 501 * 1024 * 1024;
const MAX_ACCOUNT_UPLOAD_BODY_BYTES = 501 * 1024 * 1024;

// The original FastAPI service remains a separate process. Stream requests
// directly so large media uploads are not buffered in the Express server.
export const translationProxy: RequestHandler = async (req, res) => {
  const queryAt = req.url.indexOf("?");
  const pathname = queryAt < 0 ? req.url : req.url.slice(0, queryAt);
  // This read-only worker probe must work without Clerk or a protection-bypass
  // token so Android release checks detect deployment access gates.
  const publicHealth = req.method === "GET" && pathname === "/health";
  const userId = safeGetUserId(req) ?? res.locals.guestId;
  if (!userId && !publicHealth) {
    res.status(401).json({ code: "identity_required", detail: "Sign in again or restore your guest trial to translate videos." });
    return;
  }
  if (!process.env.SESSION_SECRET && !publicHealth) {
    res.status(503).json({ detail: "The translation gateway is not configured." });
    return;
  }
  const statusOf = req.method === "GET" ? /^\/jobs\/([a-f0-9]{32})$/.exec(pathname)?.[1] : undefined;
  if (statusOf && userId) {
    try {
      const lapsed = await lapsedJobStatus(userId, statusOf);
      if (lapsed) { res.setHeader("Cache-Control", "no-store"); res.json(lapsed); return; }
    } catch (error) {
      logger.error({ error }, "Could not check for an expired lease; asking the worker");
    }
  }
  const kind = req.method === "POST"
    ? pathname === "/upload-intents" ? "intent" : pathname === "/jobs" ? "job"
      : pathname === "/previews" ? "preview" : /^\/previews\/[a-f0-9]{32}\/(quote|prepare|heartbeat)$/.test(pathname) ? "quote"
      : /^\/jobs\/[a-f0-9]{32}\/stop$/.test(pathname) ? "stop"
      : /^\/jobs\/[a-f0-9]{32}\/retry$/.test(pathname) ? "retry"
      : /^\/jobs\/[a-f0-9]{32}\/subtitle-renders$/.test(pathname) ? "render"
      : /^\/jobs\/[a-f0-9]{32}\/correct$/.test(pathname) && !isGuestIdentity(userId) ? "correction" : null
    : null;
  const maxBodyBytes = isGuestIdentity(userId) ? MAX_TEST_UPLOAD_BODY_BYTES : MAX_ACCOUNT_UPLOAD_BODY_BYTES;
  const correctionBody = kind === "correction" || kind === "quote" || kind === "stop" || kind === "retry" || kind === "render" ? JSON.stringify(req.body ?? {}) : undefined;
  let reservedDay: string | null = null;
  let released = false;
  const releaseUnacceptedJob = async () => {
    if ((kind !== "job" && kind !== "correction" && kind !== "retry") || !reservedDay || released) return;
    released = true;
    try {
      await releaseTranslationTestAdmission("job", reservedDay);
    } catch (error) {
      // A failed release keeps the conservative limit; never accidentally
      // grant another paid job while the ledger is unavailable.
      logger.error({ error }, "Could not release a cancelled translation test slot");
    }
  };
  if (req.method === "POST") {
    // Reject every other POST instead of letting URL normalization or encoding
    // turn an unchecked path into a cost-bearing FastAPI route.
    if (!kind) {
      res.status(404).json({ detail: "Endpoint not found." });
      return;
    }
    if ((kind === "job" || kind === "retry") && req.headers["x-billing-unit-version"] !== "2") {
      res.status(409).json({ detail: "Update the app before translating: billing now uses seconds." }); return;
    }
    const length = Number(req.headers["content-length"] ?? 0);
    if (
      ((kind === "job" || kind === "preview") && (!Number.isSafeInteger(length) || length > maxBodyBytes)) ||
      (kind === "intent" && (length > 0 || req.headers["transfer-encoding"]))
    ) {
      res.setHeader("Connection", "close");
      res.status(413).json({
        detail: kind === "job" || kind === "preview"
          ? "This file is too large to upload. Please choose a file under 500 MB."
          : "Upload preparation must not include a request body.",
      });
      return;
    }
    try {
      // Verified purchasers and the verified owner do not consume trial slots.
      // A signed-in account, starter balance, or caller header is not proof of payment.
      // Upload intents and re-quotes don't call providers and aren't new preparations.
      // The already-owned preview is reused by /prepare and /quote.
      if (!["quote","stop","intent","preview","render"].includes(kind) && await translationPriority(userId) === "free" &&
          !(await hasTrialTesterAccess(userId))) {
        reservedDay = await reserveTranslationTestAdmission("job",
          userId, await trialDevice(req,res,userId));
      }
    } catch (error) {
      if ((error as {statusCode?:number}).statusCode===429) {
        res.setHeader("Retry-After",secondsUntilNextUtcDay());
        res.status(429).json({code:(error as {code:string}).code,detail:(error as Error).message});
        return;
      }
      logger.error({ error }, "Public translation test safeguard unavailable");
      res.status(503).json({
        code: "translation_safeguard_unavailable",
        detail: "Translation is temporarily unavailable while its usage safeguard is offline.",
      });
      return;
    }
    // If the client disconnected while the database reservation was pending,
    // there was never a complete multipart request for the worker to accept.
    if (kind === "job" && req.destroyed && !req.complete) {
      await releaseUnacceptedJob();
      return;
    }
  }

  const target = buildWorkerUrl(
    pathname.startsWith("/") ? pathname : `/${pathname}`,
  );
  target.search = queryAt < 0 ? "" : req.url.slice(queryAt);

  let uploadTooLarge = false;
  let previousOwners: string[] = [];
  if (userId && !isGuestIdentity(userId) && (req.method === "GET" || req.method === "DELETE" || kind === "render")) {
    try { previousOwners = await transferredGuestIds(userId); }
    catch { res.status(503).json({ detail: "Your Library could not be verified." }); return; }
  }
  const forwardedHeaders = { ...req.headers };
  if (correctionBody !== undefined) delete forwardedHeaders["transfer-encoding"];
  let cloudRunAuthHeader: Record<string, string> = {};
  if (target.protocol === "https:") {
    try {
      const idToken = await getCloudRunIdToken(target.origin);
      if (idToken) cloudRunAuthHeader = { authorization: `Bearer ${idToken}` };
    } catch (error) {
      logger.error({ err: error, errorMessage: error instanceof Error ? error.message : String(error) }, "Failed to obtain Cloud Run ID token for worker proxy");
      res.status(503).json({ detail: "Translation service authentication is temporarily unavailable." });
      return;
    }
  }
  const dispatchViaCloudTasks =
    isCloudTasksEnabled() && (kind === "job" || kind === "retry" || kind === "correction");
  const makeRequest = target.protocol === "https:" ? httpsRequest : httpRequest;
  const upstream = makeRequest(
    target,
    {
      method: req.method,
      headers: {
        ...forwardedHeaders,
        "x-avt-request-id": res.locals.translationRequestId ?? "",
        ...(dispatchViaCloudTasks ? { "x-translation-dispatch-mode": "cloud-tasks" } : {}),
        ...(correctionBody === undefined ? {} : {
          "content-type": "application/json",
          "content-length": String(Buffer.byteLength(correctionBody)),
        }),
        // The worker only needs the identity and gateway authentication.
        "x-guest-token": "",
        ...(publicHealth ? { authorization: "", cookie: "" } : {}),
        ...cloudRunAuthHeader,
        host: target.host,
        // Never accept a caller-supplied owner identity; this value comes
        // from the verified Clerk bearer token on this request.
        "x-translation-user-id": userId ?? "",
        // Never trust a caller-supplied alias. Only server-verified ownership
        // may grant access to a moved guest Library, never new guest spending.
        "x-translation-previous-owners": JSON.stringify(previousOwners),
        "x-translation-device-id": kind === "preview" ? await trialDevice(req,res,userId) : "",
        "x-translation-admin-access": "",
        "x-translation-signed-in": !userId || isGuestIdentity(userId) ? "0" : "1",
        // The worker may need to bind a forwarded port in development.
        // Only this quota-enforcing gateway may submit paid-work requests.
        "x-translation-proxy-auth": process.env.SESSION_SECRET
          ? createHmac("sha256", process.env.SESSION_SECRET)
              .update("any-video-translate-internal-gateway-v1")
              .digest("hex")
          : "",
      },
    },
    (response) => {
      res.locals.objectHistory = response.headers["x-avt-internal-object-history"];
      const forward = () => {
        res.status(response.statusCode ?? 502);
        for (const [name, value] of Object.entries(response.headers)) {
          if (name.startsWith("x-avt-internal-")) continue;
          if (["x-avt-server-instance-id", "x-avt-server-started-at", "x-avt-request-id"].includes(name)) continue;
          if (value !== undefined) res.setHeader(name, value);
        }
        if (publicHealth) res.setHeader("Cache-Control", "no-store");
        response.pipe(res);
      };
      // FastAPI's /jobs endpoint registers a job only on its 2xx path.
      // Every 4xx is a confirmed pre-registration rejection (including bad
      // media, oversized files and cancelled uploads), not paid work.
      if ((kind === "job" || kind === "correction" || kind === "retry") && response.statusCode != null &&
          response.statusCode >= 400 && response.statusCode < 500) {
        void releaseUnacceptedJob().then(forward);
      } else if (
        dispatchViaCloudTasks &&
        response.statusCode != null &&
        response.statusCode >= 200 &&
        response.statusCode < 300
      ) {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () => {
          void (async () => {
            const rawBody = Buffer.concat(chunks).toString("utf8");
            let jobId: string | null = null;
            try {
              const parsed = JSON.parse(rawBody) as { job_id?: string };
              if (typeof parsed.job_id === "string" && /^[a-f0-9]{32}$/.test(parsed.job_id)) {
                jobId = parsed.job_id;
              }
            } catch {
              // Fall through to error handling below
            }
            if (!jobId) {
              logger.error({ rawBody }, "Worker returned 2xx without valid job_id during Cloud Tasks dispatch");
              await releaseUnacceptedJob();
              if (!res.headersSent) {
                res.status(502).json({ detail: "Translation job could not be scheduled." });
              }
              return;
            }
            try {
              await enqueueTranslationJobTask(jobId);
            } catch (error) {
              logger.error({ error, jobId }, "Cloud Tasks enqueue failed; releasing reserved minutes");
              if (userId) {
                try {
                  await releaseMinutes(userId, jobId, "cloud-tasks-enqueue-failed");
                } catch (releaseErr) {
                  logger.error({ releaseErr, jobId }, "Failed to release minutes after Cloud Tasks enqueue error");
                }
              }
              await releaseUnacceptedJob();
              if (!res.headersSent) {
                res.status(503).json({ detail: "Translation queue is temporarily unavailable. Your minutes were not charged." });
              }
              return;
            }
            res.status(response.statusCode ?? 200);
            for (const [name, value] of Object.entries(response.headers)) {
              if (name.startsWith("x-avt-internal-")) continue;
              if (["x-avt-server-instance-id", "x-avt-server-started-at", "x-avt-request-id", "content-length", "transfer-encoding"].includes(name)) continue;
              if (value !== undefined) res.setHeader(name, value);
            }
            res.setHeader("content-type", "application/json; charset=utf-8");
            res.send(rawBody);
          })();
        });
      } else {
        forward();
      }
    },
  );

  upstream.on("error", (error) => {
    if (uploadTooLarge) return;
    logger.error({ error }, "Translation backend request failed");
    if (!res.headersSent) {
      res.status(502).json({ detail: "Translation service is unavailable." });
    } else {
      res.destroy(error);
    }
  });

  if (req.method === "POST" && (pathname === "/jobs" || pathname === "/previews")) {
    let received = 0;
    req.on("data", (chunk: Buffer) => {
      if (uploadTooLarge) return;
      received += chunk.length;
      if (received > maxBodyBytes) {
        uploadTooLarge = true;
        req.unpipe(upstream);
        upstream.destroy();
        void releaseUnacceptedJob().then(() => {
          if (!res.headersSent) {
            res.setHeader("Connection", "close");
            res.status(413).json({ detail: "This file is too large to upload. Please choose a file under 500 MB." });
          } else {
            res.destroy();
          }
        });
      }
    });
  }
  req.on("aborted", () => {
    upstream.destroy();
    if (kind === "job" && !req.complete) void releaseUnacceptedJob();
  });
  // JSON correction bodies have already been consumed by express.json().
  if (kind === "correction" || kind === "quote" || kind === "stop" || kind === "retry") {
    upstream.end(correctionBody);
  } else req.pipe(upstream);
};