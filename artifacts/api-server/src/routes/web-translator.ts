import { Router, type RequestHandler } from "express";
import { getAuth } from "@clerk/express";
import { Readable } from "node:stream";
import { pool } from "@workspace/db";
import { getCreditBalance } from "../lib/translation-billing";
import { getLanguageCatalog } from "../lib/language-catalog";
import { translationQuote } from "../lib/translation-policy";
import { isAccountActive } from "../lib/account-state";
import feedbackRouter from "./translation-feedback";
import { getFeedback } from "../lib/translation-feedback";
import {
  listWebJobs, refreshWebJob, saveWebJob, readWebJob, signMediaTicket, verifyMediaTicket,
  workerHeaders, type WebJob,
} from "../lib/web-translation-history";
import { workerFetch } from "../lib/worker-client";

const router = Router();
const fail = (res: Parameters<RequestHandler>[1], message: string) => res.status(503).json({ error: message });
router.get("/media/:id/:kind", async (req, res) => {
  const ticket = verifyMediaTicket(req.query.ticket);
  if (!ticket || ticket.jobId !== req.params.id || ticket.kind !== req.params.kind) {
    res.status(403).json({ error: "This media link has expired." }); return;
  }
  try {
    const job = await readWebJob(ticket.userId, ticket.jobId);
    if (!job || job.stage !== "done" || !(await isAccountActive(ticket.userId))) {
      res.status(404).json({ error: "This translation has been removed." }); return;
    }
    const headers: Record<string, string> = workerHeaders(ticket.userId);
    if (req.header("range")) headers.range = req.header("range")!;
    const response = await workerFetch(`/jobs/${ticket.jobId}/${ticket.kind}`, { headers });
    res.status(response.status);
    for (const h of ["content-type", "content-length", "content-range", "accept-ranges", "content-disposition"]) {
      const value = response.headers.get(h); if (value) res.setHeader(h, value);
    }
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    if (response.body) {
      const stream = Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]);
      stream.on("error", () => res.destroy());
      res.on("close", () => stream.destroy());
      stream.pipe(res);
    } else res.end();
  } catch { if (!res.headersSent) fail(res, "Media is temporarily unavailable."); else res.destroy(); }
});

router.use(async (req, res, next) => {
  const userId = getAuth(req).userId;
  if (!userId) { res.status(401).json({ error: "Sign in to use the web translator." }); return; }
  try {
    if (!(await isAccountActive(userId))) { res.status(403).json({ error: "Account access is unavailable." }); return; }
    res.locals.userId = userId;
    res.setHeader("Cache-Control", "private, no-store"); next();
  } catch { fail(res, "Account access could not be verified."); }
});
router.post("/quote", async (req, res) => {
  const { duration_sec, target_lang } = req.body ?? {};
  if (typeof duration_sec !== "number" || !Number.isFinite(duration_sec) ||
      duration_sec <= 0 || duration_sec > 1800 || typeof target_lang !== "string") {
    res.status(400).json({ error: "Choose a readable file up to 30 minutes long and a supported language." }); return;
  }
  try {
    const source = typeof req.body.source_lang === "string" ? req.body.source_lang : "auto";
    const catalog = await getLanguageCatalog(res.locals.userId);
    const target = catalog.find(l => l.code === target_lang && l.translationAvailable);
    if (!target) { res.status(400).json({ error: "This translation language is not available." }); return; }
    if (source !== "auto" && !catalog.some(l => l.code === source)) {
      res.status(400).json({ error: "This spoken language is not available." }); return;
    }
    const quote = await translationQuote(duration_sec, source, target_lang, req.body.add_subtitles === true);
    const credits = await getCreditBalance(res.locals.userId);
    res.json({ ...quote, available: credits.available, unlimited: Boolean(credits.unlimited),
      can_translate: Boolean(credits.unlimited) || credits.available >= quote.minutes });
  } catch { fail(res, "The translation cost could not be checked."); }
});
router.get("/library", async (_req, res) => {
  try {
    const userId = res.locals.userId as string;
    const response = await workerFetch("/jobs", { headers: workerHeaders(userId), signal: AbortSignal.timeout(4000) });
    if (!response.ok) throw new Error("Worker unavailable");
    const live = await response.json() as { jobs: WebJob[] };
    for (const state of live.jobs) await saveWebJob(userId, "live", state);
    const jobs = await listWebJobs(userId);
    // A worker restart cannot leave a permanently live-looking history card.
    const present = new Set(live.jobs.map(job => job.job_id));
    for (const job of jobs) if (job.stage !== "removed" && job.stage !== "failed" && !present.has(job.job_id)) {
      job.stage = "removed";
      await saveWebJob(userId, "live", job);
    }
    res.json({ jobs });
  } catch { fail(res, "Your Library is temporarily unavailable. Please try again."); }
});
router.get("/jobs/:id", async (req, res) => {
  try {
    const job = await refreshWebJob(res.locals.userId, String(req.params.id));
    if (!job) { res.status(404).json({ error: "Translation not found." }); return; }
    res.json({ job: { ...job, feedback: await getFeedback(res.locals.userId, job.job_id) } });
  } catch { fail(res, "Translation status is temporarily unavailable."); }
});
router.get("/jobs/:id/media-url", async (req, res) => {
  if (typeof req.query.kind !== "string" || !["result", "original", "captions", "subtitles", "text", "download", "preview", "original-preview"].includes(req.query.kind)) {
    res.status(400).json({ error: "Choose an available media type." }); return;
  }
  try {
    const job = await refreshWebJob(res.locals.userId, String(req.params.id));
    if (!job || job.stage === "removed") { res.status(404).json({ error: "Translation has been removed." }); return; }
    if (job.stage !== "done") { res.status(409).json({ error: "Translation is not ready yet." }); return; }
    const expires = Math.min(job.expires_at ?? 0, Math.floor(Date.now() / 1000) + 1800);
    const ticket = signMediaTicket({ userId: res.locals.userId, jobId: job.job_id, kind: req.query.kind, expires });
    res.json({ url: `/api/web/media/${job.job_id}/${req.query.kind}?ticket=${encodeURIComponent(ticket)}`, expires_at: expires });
  } catch { fail(res, "The media link could not be prepared."); }
});
router.post("/jobs/:id/watched", async (req, res) => {
  try {
    const result = await pool.query(
      "UPDATE translation_web_history SET watched=true WHERE user_id=$1 AND job_id=$2 RETURNING job_id",
      [res.locals.userId, req.params.id],
    );
    res.status(result.rowCount ? 200 : 404).json({ watched: Boolean(result.rowCount) });
  } catch { fail(res, "Watched status could not be saved."); }
});
router.use(feedbackRouter);
export default router;
