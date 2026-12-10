import { fmtClock, sourceDuration } from "@workspace/api-client-react/translation-progress";
import type { ProgressDetails } from "@workspace/api-client-react/translation-progress";
export { fmtClock, sourceDuration, pct, stageSteps, stageSeconds, repairNote, stageLabel, STAGE_LABEL } from "@workspace/api-client-react/translation-progress";
export type { ProgressDetails, StageStep } from "@workspace/api-client-react/translation-progress";
export type TranscriptLine = { start: number; end: number; text: string; original: string; timing?: { start: number; end: number } };
export type JobFeedback = { rating: "good" | "needs_work"; reason: string | null; comment: string | null };
export type Job = {
  queue_notice?: string | null;
  feedback?: JobFeedback | null;
  job_id: string;
  filename: string;
  audio_only?: boolean;
  output_extension?: string;
  output_mime?: string;
  download_name?: string;
  target_lang: string;
  source_lang: string;
  detected_language: string | null;
  duration_sec: number;
  video_width?: number | null;
  video_height?: number | null;
  source_duration_sec?: number;
  stop_completed_duration_sec?: number | null;
  minutes: number;
  stage: string;
  progress: number;
  error: string | null;
  billing_released?: boolean | null;
  billing_checked?: boolean | null;
  billing_refunded?: boolean | null;
  confirmed_multiplier?: number | null;
  media_available?: boolean | null;
  support_reference?: string | null;
  created_at: number;
  expires_at: number | null;
  transcript: TranscriptLine[];
  correction_used: boolean;
  watched: boolean;
  add_subtitles?: boolean;
  subtitles_only?: boolean;
  voice_provider?: string | null;
  subtitle_language?: string | null;
  stop_requested?: boolean;
  partial?: boolean;
  completed_duration_sec?: number;
  consumed_minutes?: number | null;
  released_minutes?: number;
  total_chunks?: number;
  translated_chunks?: number;
  voiced_chunks?: number;
  progress_details?: ProgressDetails | null;
  performance?: { phases?: Record<string, { elapsed_seconds?: number; busy_seconds?: number; calls?: number }> };
  stage_timings?: Record<string, number> | null;
};

export function partialCreditSummary(job: Job): string {
  const consumed = job.consumed_minutes ?? 0;
  const released = job.released_minutes ?? 0;
  if (consumed === 0 && released === 0) return "No minutes charged.";
  return `${fmtClock(consumed)} consumed, ${fmtClock(released)} released.`;
}
export type Lang = { code: string; name: string; native: string; region: string; voiceAvailable: boolean; translationAvailable?: boolean; voiceProvider?: string | null };

export const MAX_BYTES = 500 * 1024 * 1024;
export const MAX_SEC = 1800;

export function chunkProgress(j: Job): string | null {
  if (!["muxing", "mixing", "settling", "done"].includes(j.stage)) return null;
  const total = j.total_chunks ?? j.transcript.length;
  if (!total || !["translating", "dubbing", "synthesizing"].includes(j.stage)) return null;
  const translated = j.translated_chunks ?? j.transcript.filter((r) => r.text.trim()).length;
  const voiced = j.voiced_chunks ?? j.transcript.filter((r) => r.timing != null).length;
  const text = `${translated < total ? "Translating" : "Translated"} ${translated}/${total}`;
  return j.subtitles_only ? text : `${text} · Voices ready ${voiced}/${total}`;
}
export const isTerminal = (s: string) => s === "done" || s === "failed" || s === "removed";
export const isActive = (j: Job) => !isTerminal(j.stage);
export const fullStoppedResult = (j: Job) => j.partial && j.source_duration_sec != null &&
  (j.completed_duration_sec ?? 0) >= j.source_duration_sec - .01;
export const stoppedResultLabel = (j: Job) => fullStoppedResult(j) ? "Full video finished" :
  j.source_duration_sec == null ? "Saved translation" : "Completed portion ready";

export function fmtLeft(expires: number | null, now = Date.now() / 1000): string | null {
  if (expires == null) return null;
  const d = expires - now;
  if (d <= 0) return "Expired";
  // Results are kept 24 hours from finishing. Whole hours, then minutes for the last hour.
  const hrs = Math.floor(d / 3600);
  if (hrs >= 1) return `Deleted in ${hrs} h`;
  return `Deleted in ${Math.max(1, Math.ceil(d / 60))} min`;
}
export const isExpired = (j: Job, now = Date.now() / 1000) => j.stage === "removed" || (j.expires_at != null && j.expires_at <= now);
export function fmtMinutes(n: number) { return `${n} minute${n === 1 ? "" : "s"}`; }
export function estimate(j: Job, now = Date.now() / 1000): string {
  const el = Math.max(0, now - j.created_at);
  if (j.progress < 0.06 || el < 10) return "Working out the time left";
  const left = (el * (1 - j.progress)) / j.progress;
  if (left < 60) return "Less than a minute left, roughly";
  return `About ${Math.round(left / 60)} min left, roughly`;
}
export function baseName(name: string) { return name.replace(/\.[^.]+$/, "").replace(/[\\/:*?"<>|]+/g, "_") || "video"; }
export function langName(langs: Lang[] | undefined, code: string) {
  if (code === "auto") return "Automatic";
  const base = code.toLowerCase().replace("_", "-").split("-")[0];
  return langs?.find((l) => l.code === code)?.name
    ?? langs?.find((l) => l.code.toLowerCase().split("-")[0] === base)?.name
    ?? code;
}

const key = (uid: string) => `avt.active-job.${uid}`;
export const getActiveId = (uid: string) => { try { return localStorage.getItem(key(uid)); } catch { return null; } };
export const setActiveId = (uid: string, id: string | null) => { try { id ? localStorage.setItem(key(uid), id) : localStorage.removeItem(key(uid)); } catch { /* ignore */ } };

// Completion is authoritative; a network error is not. Never clear another
// job's pointer, including when an older result is opened while a new job runs.
export function clearFinishedActiveId(uid: string, job: Pick<Job, "job_id" | "stage">) {
  if (isTerminal(job.stage) && getActiveId(uid) === job.job_id) setActiveId(uid, null);
}
