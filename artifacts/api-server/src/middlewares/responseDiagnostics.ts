import { randomUUID } from "node:crypto";
import type { RequestHandler } from "express";
import { logger } from "../lib/logger";
import { startupInstanceId, startupStartedAt } from "../lib/startup-state";

/** Runs before readiness/authentication so failures identify the answering process too. */
export const responseDiagnostics: RequestHandler = (req, res, next) => {
  const incoming = req.header("x-avt-client-request-id");
  const requestId = incoming && /^[a-f0-9-]{32,36}$/i.test(incoming) ? incoming : randomUUID();
  res.setHeader("X-AVT-Request-ID", requestId);
  res.setHeader("X-AVT-Server-Instance-ID", startupInstanceId);
  res.setHeader("X-AVT-Server-Started-At", startupStartedAt);
  res.locals.translationRequestId = requestId;
  res.on("finish", () => {
    if (res.statusCode !== 404) return;
    const path = req.originalUrl.split("?")[0];
    const match = path.match(/\/(jobs|previews|upload-intents)\/([a-f0-9]{32})(?:\/|$)/i);
    const history = res.locals.objectHistory;
    logger.warn({
      event: "api_404", requestId, serverInstanceId: startupInstanceId, serverStartedAt: startupStartedAt,
      method: req.method, path, fileJobId: match?.[2] ?? null, objectKind: match?.[1] ?? null,
      everExisted: history === "known" ? true : null,
      historyLookup: history ?? (match ? "not_checked_at_gateway" : "no_object_id_in_path"),
    }, "API returned 404");
  });
  next();
};
