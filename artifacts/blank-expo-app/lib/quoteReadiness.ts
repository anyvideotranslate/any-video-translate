/** Pure readiness rules for the prepared server quote. No network. */
export type ReadinessQuote = {
  preparation_complete?: boolean; requires_source_confirmation?: boolean; detected_language: string | null;
  can_translate: boolean; unlimited: boolean; target_lang: string; source_lang: string; minutes: number;
};
export type SourceCandidate = { code: string; probability: number };
/** Top valid, available candidates (deduped, ranked), at most `max`. Pure. */
export function topSourceCandidates(list: unknown, available: readonly string[], max = 3): string[] {
  if (!Array.isArray(list)) return [];
  const ok = new Set(available); const seen = new Set<string>();
  return (list as SourceCandidate[])
    .filter((c) => c && typeof c.code === 'string' && Number.isFinite(c.probability) && ok.has(c.code))
    .sort((a, b) => b.probability - a.probability)
    .filter((c) => (seen.has(c.code) ? false : (seen.add(c.code), true)))
    .slice(0, max).map((c) => c.code);
}
export type PrepProgress = { phase: 'uploading'; pct: number } | { phase: 'checking' };

/** Automatic detection was inconclusive: the user must choose the spoken language. An explicit source clears it. */
export function needsSourceChoice(q: ReadinessQuote | null | undefined, source: string): boolean {
  if (!q || source !== 'auto') return false;
  return q.requires_source_confirmation === true || (q.preparation_complete === true && !q.detected_language);
}

/** Translate is allowed only for a finished, current, affordable quote with a confirmed source. */
export function quoteReady(q: ReadinessQuote | null | undefined, target: string, source: string): boolean {
  if (!q || q.preparation_complete === false || needsSourceChoice(q, source)) return false;
  if (q.requires_source_confirmation === true) return false;
  if (!(q.unlimited || q.can_translate)) return false;
  return q.target_lang === target && (source === 'auto' || q.source_lang === source);
}

export function progressLabel(p: PrepProgress | null): string | null {
  if (!p) return null;
  return p.phase === 'uploading' ? `Uploading… ${Math.max(0, Math.min(100, Math.round(p.pct)))}%` : 'Checking language…';
}

/** Local instant estimate from on-device metadata: max(5s, duration) times rate, at least 5 seconds. */
export function localMinutes(durationSec: number, rate: number): number {
  return Math.max(5, Math.ceil(Math.max(5, Math.ceil(durationSec)) * rate));
}

/** Use only after Translate: increases above the clicked price need consent. */
export function needsPriceConsent(shown: number | null, exact: number, acceptedKey: string | null, key: string): boolean {
  if (shown === null || exact <= shown) return false;
  return acceptedKey !== key;
}
