/** Presentation of the existing job-status payload, shared by web and native. */
export type ProgressDetails = { translated_lines?: number; total_lines?: number; voice_generations?: number; voices_ready?: number; repair_lines?: number; repair_attempts?: number; placed_lines?: number };
export type ProgressSnapshot = {
  stage: string;
  progress?: number;
  created_at?: number;
  duration_sec?: number;
  source_duration_sec?: number;
  completed_duration_sec?: number;
  partial?: boolean;
  subtitles_only?: boolean;
  total_chunks?: number;
  translated_chunks?: number;
  voiced_chunks?: number;
  progress_details?: ProgressDetails | null;
  performance?: { phases?: Record<string, { elapsed_seconds?: number; busy_seconds?: number; calls?: number }> };
  stage_timings?: Record<string, number> | null;
};
export type StageStep = { key: string; label: string; done: number | null; total: number | null; state: "done" | "active" | "waiting" };
const ORDER = ["preparing", "transcribing", "translating", "dubbing", "muxing"];
const norm = (s: string) => s === "extracting" || s === "queued" ? "preparing" : s === "synthesizing" ? "dubbing" : s === "mixing" || s === "settling" ? "muxing" : s;
export function stageSteps(j: ProgressSnapshot): StageStep[] {
  const d = j.progress_details ?? {};
  const total = d.total_lines ?? j.total_chunks ?? null;
  const cur = j.stage === "done" ? ORDER.length : ORDER.indexOf(norm(j.stage));
  const steps: [string, string, number | null, number | null][] = [
    ["preparing", "Preparing the file", null, null],
    ["transcribing", "Listening to the speech", null, null],
    ["translating", "Translating lines", d.translated_lines ?? j.translated_chunks ?? null, total],
  ];
  if (!j.subtitles_only) steps.push(["dubbing", "Voices ready", d.voices_ready ?? j.voiced_chunks ?? null, total]);
  steps.push(["muxing", "Finishing your video…", d.placed_lines ?? null, d.placed_lines != null ? total : null]);
  return steps.map(([key, label, done, tot]) => {
    const i = ORDER.indexOf(key);
    let state: StageStep["state"] = cur < 0 ? "waiting" : i < cur ? "done" : i === cur ? "active" : "waiting";
    // Translation and speech can overlap; starting a voice doesn't finish all lines.
    if (j.stage !== "done" && key === "translating" && tot != null && tot > 0 && done != null && done < tot && cur >= i) state = "active";
    if (key === "muxing" && (j.stage === "dubbing" || j.stage === "synthesizing") && done != null && done > 0) state = "active";
    return { key, label, done, total: tot, state };
  });
}
export function repairNote(j: ProgressSnapshot): string | null {
  const d = j.progress_details;
  if (!d?.repair_lines) return null;
  return `Rechecking ${d.repair_lines} ${d.repair_lines === 1 ? "line" : "lines"}${d.repair_attempts ? ` (${d.repair_attempts} ${d.repair_attempts === 1 ? "attempt" : "attempts"})` : ""}`;
}
export function stageSeconds(j: ProgressSnapshot, key: string): number | null {
  const phase = key === "translating" ? "translation" : key === "dubbing" ? "voice_generation" : null;
  const measured = phase ? j.performance?.phases?.[phase]?.elapsed_seconds : undefined;
  const v = measured ?? (key === "preparing" ? j.stage_timings?.extracting ?? j.stage_timings?.queued
    : key === "muxing" ? j.stage_timings?.mixing ?? j.stage_timings?.muxing : j.stage_timings?.[key]);
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null;
}
export const STAGE_LABEL: Record<string, string> = {
  queued: "Waiting in line", preparing: "Preparing your file", extracting: "Preparing your file",
  transcribing: "Listening to the speech", translating: "Translating the words",
  synthesizing: "Recording the new voice", dubbing: "Recording the new voice",
  muxing: "Finishing your video…", mixing: "Finishing your video…", settling: "Finishing your video…",
  done: "Ready", failed: "Did not finish", removed: "Removed",
};
export const stageLabel = (s: string) => STAGE_LABEL[s] ?? "Working on it";
export const sourceDuration = (j: ProgressSnapshot) => j.source_duration_sec ?? j.duration_sec ?? 0;
/** Overall work, NOT the length of finished playable media. Speech may overlap translation. */
export function pct(j: ProgressSnapshot): number {
  if (j.stage === "done") return 100;
  if (j.stage === "queued") return 0;
  const steps = stageSteps(j);
  const weights: Record<string, number> = { preparing: 5, transcribing: 20, translating: 20, dubbing: 40, muxing: 15 };
  const legacyRanges: Record<string, [number, number]> = {
    preparing: [0, .12], transcribing: [.12, .35], translating: [.35, .45], dubbing: [.45, .85], muxing: [.85, 1],
  };
  let work = 0, total = 0;
  for (const step of steps) {
    const weight = weights[step.key];
    total += weight;
    let fraction = step.state === "done" ? 1 : 0;
    if (step.state === "active") {
      if (step.total != null && step.total > 0 && step.done != null) fraction = step.done / step.total;
      else if (typeof j.progress === "number" && Number.isFinite(j.progress)) {
        const [lo, hi] = legacyRanges[step.key];
        fraction = (j.progress - lo) / (hi - lo);
      }
    }
    work += weight * Math.max(0, Math.min(1, fraction));
  }
  return Math.min(99, Math.max(0, Math.floor(100 * work / total)));
}

/** Per-view high water mark; reset for a different job/owner, never a global cache. */
export function progressHighWater(previous: { key: string; value: number }, key: string, j?: ProgressSnapshot | null) {
  const value = j ? pct(j) : 0;
  return { key, value: previous.key === key ? Math.max(previous.value, value) : value };
}
export const isFinishing = (j: ProgressSnapshot) => norm(j.stage) === "muxing" || j.stage === "done";
export function fmtClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  const p = (n: number) => String(n).padStart(2, "0");
  return h ? `${h}:${p(m)}:${p(r)}` : `${m}:${p(r)}`;
}
