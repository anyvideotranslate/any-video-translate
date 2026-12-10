/** An estimate only: the server probes the original file and settles the actual cost. */
export function estimateTranslationMinutes(durations: readonly (number | null | undefined)[]): number | null {
  if (!durations.length || durations.some((duration) =>
    typeof duration !== 'number' || !Number.isFinite(duration) || duration <= 0)) return null;
  const total = durations.reduce<number>((sum, duration) => sum + Math.max(5, Math.ceil(duration!)), 0);
  return Number.isSafeInteger(total) ? total : null;
}

export function hasInsufficientMinutes(available: number | null, estimated: number | null, fileCount: number): boolean {
  return available !== null && fileCount > 0 && (estimated ?? fileCount) > available;
}
export type CostInput = { durationSeconds: number | null | undefined; africanSource: boolean; africanTarget: boolean; subtitlesOnly: boolean; addSubtitles: boolean };
/** Client estimate only; mirrors the server rule (one number, rounded up once per video). The server quote is authoritative. */
export function estimateVideoMinutes(i: CostInput): { total: number; translation: number; subtitles: number } | null {
  const d = i.durationSeconds;
  if (typeof d !== 'number' || !Number.isFinite(d) || d <= 0) return null;
  const min = d / 60;
  if (i.subtitlesOnly) return { total: Math.max(1, Math.ceil(min * 0.5)), translation: Math.max(1, Math.ceil(min * 0.5)), subtitles: 0 };
  const mult = i.africanTarget ? 4 : i.africanSource ? 2 : 1;
  const base = min * mult, subs = i.addSubtitles ? min * 0.25 : 0;
  const total = Math.max(1, Math.ceil(base + subs));
  const subtitles = i.addSubtitles ? total - Math.ceil(base) : 0;
  return { total, translation: total - subtitles, subtitles };
}
