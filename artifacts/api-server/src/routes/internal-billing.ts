import { createHmac, timingSafeEqual } from "node:crypto";
import { Router, type RequestHandler } from "express";
import { logger } from "../lib/logger";
import { saveWebJob } from "../lib/web-translation-history";
import { pool } from "@workspace/db";
import { translationPriority } from "../lib/translation-priority";
import { hasAfricanAccess, africanRate, AFRICAN_CODES, baseCode } from "../lib/african-languages";
import { acquireSpitch, releaseSpitch, deferSpitch } from "../lib/spitch-limits";
import { translationQuote } from "../lib/translation-policy";
import { getCreditBalance } from "../lib/translation-billing";
import { assertSecondsBilling } from "../lib/billing-units";
import { reserveTrialCost } from "../lib/trial-cost-safety";
import { preparationAdmission } from "../lib/preparation-admission";
import { recordProviderFailure } from "../lib/provider-alerts";
import {
  acknowledgeSettlement,
  registerTranslationWorkerGeneration,
  releaseMinutes,
  renewReservationLease,
  reserveMinutes,
  settleMinutes,
  settlePartialMinutes,
  previewPartialMinutes,
  startReservation,
} from "../lib/translation-billing";

const router = Router();

const requireWorkerGateway: RequestHandler = (req, res, next) => {
  const secret = process.env.SESSION_SECRET;
  const provided = req.header("x-translation-proxy-auth") ?? "";
  if (!secret || !provided) {
    res.status(403).json({ error: "Internal billing gateway authentication required." });
    return;
  }
  const expected = createHmac("sha256", secret)
    .update("any-video-translate-internal-gateway-v1")
    .digest("hex");
  const actualBuffer = Buffer.from(provided);
  const expectedBuffer = Buffer.from(expected);
  if (actualBuffer.length !== expectedBuffer.length || !timingSafeEqual(actualBuffer, expectedBuffer)) {
    res.status(403).json({ error: "Internal billing gateway authentication required." });
    return;
  }
  next();
};

function billingError(res: Parameters<RequestHandler>[1], error: unknown): void {
  const statusCode = typeof error === "object" && error !== null &&
    "statusCode" in error && typeof error.statusCode === "number"
    ? error.statusCode
    : 503;
  logger.error({ error }, "Internal translation credit operation failed");
  res.status(statusCode).json({
    error: error instanceof Error ? error.message : "Translation billing is temporarily unavailable.",
  });
}

router.use(requireWorkerGateway);
router.post("/preparation-admission", async(req,res)=>{
  try {
    if (req.body?.unitVersion!==2) {
      res.status(400).json({error:"A versioned preparation operation is required."}); return;
    }
    await preparationAdmission({...req.body, action:req.body.preparationAction});
    res.json({admitted:true});
  } catch(error) { billingError(res,error); }
});
router.post("/trial-budget", async(req,res)=>{
  try {
    if (req.body?.unitVersion!==2 || typeof req.body?.userId!=="string" ||
        typeof req.body?.operation!=="string") {
      res.status(400).json({error:"A versioned trial budget operation is required."});return;
    }
    await assertSecondsBilling();
    await reserveTrialCost(req.body.userId,req.body.operation,req.body.seconds);
    res.json({admitted:true});
  } catch(error) { billingError(res,error); }
});
router.post("/provider-error", async (req, res) => {
  try {
    await recordProviderFailure(req.body);
    res.json({ recorded: true });
  } catch {
    logger.error("Provider incident delivery is pending");
    res.status(503).json({ error: "Provider incident delivery is pending." });
  }
});
router.use(async (req, res, next) => {
  if (["/reserve", "/reserve-correction", "/settle", "/release", "/partial-settle",
    "/settle-partial", "/acknowledge", "/resize", "/heartbeat", "/start"].includes(req.path)) {
    if (req.body?.unitVersion !== 2) {
      res.status(409).json({ error: "Update the worker: this billing API requires seconds." }); return;
    }
    try { await assertSecondsBilling(); } catch (error) { billingError(res, error); return; }
  }
  next();
});

router.post("/spitch/acquire", async (req, res) => {
  const { requestId, kind, seconds } = req.body ?? {};
  if (typeof requestId !== "string" || !/^[a-f0-9]{32}$/.test(requestId) ||
      !["stt", "voice", "text"].includes(kind) || typeof seconds !== "number" ||
      !Number.isFinite(seconds) || seconds < 0 || seconds > 180 ||
      (kind === "text" && seconds !== 0) || (kind !== "text" && seconds <= 0)) {
    res.status(400).json({ error: "Invalid Spitch admission." }); return;
  }
  try { res.json(await acquireSpitch(requestId, kind, seconds)); }
  catch (error) { billingError(res, error); }
});
router.post("/spitch/release", async (req, res) => {
  if (typeof req.body?.requestId !== "string" || !/^[a-f0-9]{32}$/.test(req.body.requestId)) {
    res.status(400).json({ error: "Invalid Spitch request." }); return;
  }
  try { await releaseSpitch(req.body.requestId); res.json({ released: true }); }
  catch (error) { billingError(res, error); }
});
router.post("/spitch/defer", async (req, res) => {
  const seconds = req.body?.seconds;
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 0 || seconds > 86400 * 365) {
    res.status(400).json({ error: "Invalid Spitch cooldown." }); return;
  }
  try { await deferSpitch(seconds); res.json({ deferred: true }); }
  catch (error) { billingError(res, error); }
});
router.post("/african-access", async (req, res) => {
  if (typeof req.body?.userId !== "string") { res.status(400).json({ error: "User required." }); return; }
  try { res.json({ allowed: await hasAfricanAccess(req.body.userId) }); }
  catch (error) { billingError(res, error); }
});

router.post("/quote", async (req, res) => {
  const { userId, durationSec, sourceLang, targetLang, addSubtitles } = req.body ?? {};
  if (typeof userId !== "string" || typeof durationSec !== "number" ||
      typeof sourceLang !== "string" || typeof targetLang !== "string") {
    res.status(400).json({ error: "Invalid translation quote." }); return;
  }
  try {
    if ([sourceLang, targetLang].some(l => AFRICAN_CODES.has(baseCode(l))) && !(await hasAfricanAccess(userId))) {
      res.status(403).json({ error: "Sign in to use African languages." }); return;
    }
    const quote = await translationQuote(durationSec, sourceLang, targetLang, addSubtitles === true, req.body.subtitlesOnly === true);
    const balance = await getCreditBalance(userId);
    res.json({ ...quote, available: balance.available, unlimited: Boolean(balance.unlimited),
      can_translate: balance.financialReady === true && (Boolean(balance.unlimited) || balance.available >= quote.minutes) });
  } catch (error) { billingError(res, error); }
});

router.post("/job-recovery", async (req, res) => {
  const { userId, jobId } = req.body ?? {};
  if (typeof userId !== "string" || !userId ||
      typeof jobId !== "string" || !/^[a-f0-9]{32}$/.test(jobId)) {
    res.status(400).json({ error: "Invalid recovery request." }); return;
  }
  try {
    const result = await pool.query<{ status: string; billing_released: boolean; billing_refunded: boolean; lease_lapsed: boolean }>(
      `SELECT status,
        (status IN ('released','cancelled') AND NOT promo_debited
          AND coalesce(refunded_paid_minutes,0)=0) AS billing_released,
        (coalesce(refunded_paid_minutes,0)>0 OR refunded_promo_minutes>0) AS billing_refunded,
        lease_lapsed_at IS NOT NULL AS lease_lapsed
       FROM translation_credit_reservations WHERE job_id=$1 AND user_id=$2`,
      [jobId, userId],
    );
    const deleted = await pool.query(
      "SELECT 1 FROM account_deletion_state WHERE user_id=$1", [userId],
    );
    res.json({ state: result.rows[0]?.status ?? "missing",
      billing_released: result.rows[0]?.billing_released === true,
      billing_refunded: result.rows[0]?.billing_refunded === true,
      lease_lapsed: result.rows[0]?.lease_lapsed === true,
      account_deleted: Boolean(deleted.rows.length) });
  } catch (error) { billingError(res, error); }
});

router.post("/job-state", async (req, res) => {
  const { userId, workerGeneration, metadata } = req.body ?? {};
  if (typeof userId !== "string" || typeof workerGeneration !== "string" || !metadata) {
    res.status(400).json({ error: "Invalid job metadata." }); return;
  }
  try { await saveWebJob(userId, workerGeneration, metadata); res.json({ saved: true }); }
  catch { res.status(503).json({ error: "Job history is temporarily unavailable." }); }
});

router.post("/reserve-correction", async (req, res) => {
  const { userId, jobId, minutes, workerGeneration, parentJobId } = req.body ?? {};
  if (typeof userId !== "string" || typeof jobId !== "string" || typeof parentJobId !== "string" ||
      typeof workerGeneration !== "string" || !workerGeneration || !Number.isSafeInteger(minutes) || minutes < 1) {
    res.status(400).json({ error: "Invalid correction reservation." }); return;
  }
  try {
    const priority = await translationPriority(userId);
    await reserveMinutes(userId, jobId, minutes, workerGeneration, parentJobId);
    await reserveTrialCost(userId,`job:${jobId}`,minutes);
    res.json({ reserved: true, jobId, minutes, priority });
  } catch (error) { billingError(res, error); }
});

router.post("/release-correction", async (req, res) => {
  const { userId, jobId, parentJobId, workerGeneration } = req.body ?? {};
  if (typeof userId !== "string" || typeof jobId !== "string" || typeof parentJobId !== "string" ||
      typeof workerGeneration !== "string" || !workerGeneration) {
    res.status(400).json({ error: "Invalid correction release." }); return;
  }
  try {
    const state = await releaseMinutes(userId, jobId, workerGeneration);
    let reset = false;
    if (state === "cancelled") {
      const result = await pool.query(
        `UPDATE translation_web_history SET correction_job_id=NULL
         WHERE job_id=$1 AND user_id=$2 AND (correction_job_id=$3 OR correction_job_id IS NULL)
         AND NOT EXISTS(SELECT 1 FROM translation_web_history WHERE job_id=$3)`,
        [parentJobId, userId, jobId],
      );

      reset = Boolean(result.rowCount);
    }
    res.json({ state, reset });
  } catch (error) { billingError(res, error); }
});

router.post("/worker-start", async (req, res) => {
  const { generation, workerStartedAt } = req.body ?? {};
  if (typeof generation !== "string" || !generation.trim() ||
      typeof workerStartedAt !== "string" || !/^\d{1,20}$/.test(workerStartedAt)) {
    res.status(400).json({ error: "A worker generation and start timestamp are required." });
    return;
  }
  try {
    await registerTranslationWorkerGeneration(generation, workerStartedAt);
    res.json({ registered: true, generation });
  } catch (error) {
    billingError(res, error);
  }
});

router.post("/reserve", async (req, res) => {
  const { userId, jobId, minutes, workerGeneration } = req.body ?? {};
  if (typeof userId !== "string" || typeof jobId !== "string" ||
      typeof workerGeneration !== "string" || !workerGeneration ||
      !Number.isSafeInteger(minutes) || minutes < 1) {
    res.status(400).json({ error: "A user, job, worker generation and positive integer minute amount are required." });
    return;
  }
  try {
    const source = typeof req.body.sourceLang === "string" ? req.body.sourceLang : "auto";
    const target = typeof req.body.targetLang === "string" ? req.body.targetLang : "";
    const african = [source, target].some(code => AFRICAN_CODES.has(baseCode(code)));
    if (african && !(await hasAfricanAccess(userId))) {
      res.status(403).json({ error: "Sign in and verify your primary email to test African languages." }); return;
    }
    const rate = typeof req.body.durationSec === "number"
      ? await translationQuote(req.body.durationSec, source, target, req.body.addSubtitles === true, req.body.subtitlesOnly === true)
      : africanRate(source, target);
    if ("minutes" in rate && rate.minutes !== minutes) {
      res.status(409).json({ error: "The confirmed cost does not match the server quote." }); return;
    }
    if (african && req.body.confirmedMultiplier !== rate.multiplier) {
      res.status(409).json({ error: "Confirm the African-language credit rate before translating." }); return;
    }
    const priority = await translationPriority(userId);
    await reserveMinutes(userId, jobId, minutes, workerGeneration);
    await reserveTrialCost(userId,`job:${jobId}`,minutes);
    res.json({ reserved: true, jobId, minutes, priority, africanAccess: african });
  } catch (error) {
    billingError(res, error);
  }
});

router.post("/start", async (req, res) => {
  const { userId, jobId, workerGeneration } = req.body ?? {};
  if (typeof userId !== "string" || !userId || typeof jobId !== "string" || !jobId ||
      typeof workerGeneration !== "string" || !workerGeneration) {
    res.status(400).json({ error: "A user, job and worker generation are required." });
    return;
  }
  try {
    const result = await startReservation(userId, jobId, workerGeneration);
    res.status(result.started ? 200 : 409).json({
      ...result, jobId,
      ...(result.started ? {} : { error: "This translation can no longer be started." }),
    });
  } catch (error) {
    billingError(res, error);
  }
});

router.post("/heartbeat", async (req, res) => {
  const { userId, jobId } = req.body ?? {};
  if (typeof userId !== "string" || !userId || typeof jobId !== "string" || !jobId) {
    res.status(400).json({ error: "A user and job are required." });
    return;
  }
  try {
    const result = await renewReservationLease(userId, jobId);
    if (!result.renewed && result.reason !== "finished") {
      res.status(409).json({
        ...result,
        jobId,
        error: "Translation reservation lease could not be renewed.",
      });
      return;
    }
    res.json({ ...result, jobId });
  } catch (error) {
    billingError(res, error);
  }
});

router.post("/settle", async (req, res) => {
  const { userId, jobId } = req.body ?? {};
  if (typeof userId !== "string" || typeof jobId !== "string") {
    res.status(400).json({ error: "A user and job are required." });
    return;
  }
  try {
    const state = await settleMinutes(userId, jobId, false);
    if (state === "cancelled") {
      res.status(409).json({
        state,
        settled: false,
        jobId,
        error: "Translation reservation lease expired or was already refunded.",
      });
      return;
    }
    res.status(state === "pending" ? 202 : 200).json({
      state,
      settled: state === "settled",
      jobId,
    });
  } catch (error) {
    billingError(res, error);
  }
});

router.post("/stop-preview", async (req, res) => {
  const { userId, jobId, completedDurationSec, sourceLang, targetLang, addSubtitles } = req.body ?? {};
  if (typeof userId !== "string" || typeof jobId !== "string" ||
      !/^[a-f0-9]{32}$/.test(jobId) || typeof completedDurationSec !== "number" ||
      !Number.isFinite(completedDurationSec) || completedDurationSec < 0 ||
      typeof sourceLang !== "string" || typeof targetLang !== "string") {
    res.status(400).json({ error: "Invalid completed translation portion." }); return;
  }
  try {
    const quote = completedDurationSec === 0 ? { minutes: 0 }
      : await translationQuote(completedDurationSec, sourceLang, targetLang, addSubtitles === true, req.body.subtitlesOnly === true);
    res.json({ completedDurationSec,
      ...await previewPartialMinutes(userId, jobId, quote.minutes) });
  } catch (error) { billingError(res, error); }
});

router.post("/settle/partial", async (req, res) => {
  const { userId, jobId, completedDurationSec, sourceLang, targetLang, addSubtitles } = req.body ?? {};
  if (typeof userId !== "string" || typeof jobId !== "string" ||
      !/^[a-f0-9]{32}$/.test(jobId) || typeof completedDurationSec !== "number" ||
      !Number.isFinite(completedDurationSec) || completedDurationSec < 0 ||
      typeof sourceLang !== "string" || typeof targetLang !== "string") {
    res.status(400).json({ error: "Invalid completed translation portion." }); return;
  }
  try {
    // Only the authenticated worker can finalize this duration. Never accept
    // a customer's progress percentage or desired credit amount.
    const quote = completedDurationSec === 0 ? { minutes: 0 }
      : await translationQuote(completedDurationSec, sourceLang, targetLang, addSubtitles === true, req.body.subtitlesOnly === true);
    res.json(await settlePartialMinutes(userId, jobId, quote.minutes));
  } catch (error) { billingError(res, error); }
});

router.post("/settle/ack", async (req, res) => {
  const { userId, jobId } = req.body ?? {};
  if (typeof userId !== "string" || typeof jobId !== "string") {
    res.status(400).json({ error: "A user and job are required." });
    return;
  }
  try {
    const state = await acknowledgeSettlement(userId, jobId);
    res.status(state === "pending" ? 202 : 200).json({
      state,
      settled: state === "settled",
      jobId,
    });
  } catch (error) {
    billingError(res, error);
  }
});

router.post("/release", async (req, res) => {
  const { userId, jobId, workerGeneration } = req.body ?? {};
  if (typeof userId !== "string" || typeof jobId !== "string" ||
      typeof workerGeneration !== "string" || !workerGeneration) {
    res.status(400).json({ error: "A user, job and worker generation are required." });
    return;
  }
  try {
    const state = await releaseMinutes(userId, jobId, workerGeneration, req.body?.systemFailure === true);
    const proof = await pool.query(`SELECT
      (status IN ('released','cancelled') AND NOT promo_debited
        AND coalesce(refunded_paid_minutes,0)=0) AS billing_released,
      (coalesce(refunded_paid_minutes,0)>0 OR refunded_promo_minutes>0) AS billing_refunded,
      CASE WHEN status='settled' THEN minutes
        WHEN status IN ('released','cancelled') THEN CASE WHEN promo_debited THEN promo_minutes-refunded_promo_minutes ELSE 0 END
        ELSE NULL END AS charged_seconds
      FROM translation_credit_reservations WHERE job_id=$1 AND user_id=$2`, [jobId,userId]);
    res.status(state === "pending" ? 202 : 200).json({
      state,
      ...proof.rows[0],
      released: state === "cancelled",
      jobId,
    });
  } catch (error) {
    billingError(res, error);
  }
});

export default router;
