/** Library charge and failure labels. Charges are seconds; shown as m:ss, never as "min". */
type ChargeJob = { minutes: number; duration_sec?: number; confirmed_multiplier?: number | null; stage?: string; consumed_minutes?: number | null; billing_released?: boolean | null; billing_refunded?: boolean | null; partial?: boolean };
type FailJob = { stage?: string; partial?: boolean; billing_released?: boolean | null; billing_refunded?: boolean | null; billing_checked?: boolean | null; consumed_minutes?: number | null };

const KNOWN_RATES = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 2.25, 2.5, 3, 4];
export function fmtSeconds(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  const p = (n: number) => String(n).padStart(2, "0");
  return h ? `${h}:${p(m)}:${p(r)}` : `${m}:${p(r)}`;
}
/** Server-confirmed rate first. Historical jobs: derive only when the ratio is long enough and snaps to a known rate. */
export function chargeMultiplier(job: ChargeJob): number | null {
  const c = job.confirmed_multiplier;
  if (typeof c === "number" && Number.isFinite(c) && c > 0) return c;
  const d = job.duration_sec ?? 0, m = job.minutes;
  if (!(d >= 30) || !(m > 0)) return null; // short clips hit the 5-second minimum and rounding
  const ratio = m / d;
  const near = KNOWN_RATES.find((r) => Math.abs(ratio - r) / r <= 0.03);
  return near ?? null;
}
const fmtRate = (r: number) => `${Number(r.toFixed(2))}×`;
/** Actual charged seconds. Ledger consumed_minutes wins; confirmed no-charge or full refund is 0; the quote is
 *  used only for non-failed jobs with no ledger figure yet. null = unknown (failure still being checked). */
export function chargedSeconds(job: ChargeJob): number | null {
  const c = job.consumed_minutes;
  if (typeof c === "number" && Number.isFinite(c) && c >= 0) return c;
  if (job.billing_released === true || job.billing_refunded === true) return 0;
  if (job.stage === "failed") return null;
  return Number.isFinite(job.minutes) && job.minutes >= 0 ? job.minutes : null;
}
/** e.g. "0:24 · Yorùbá 4×". Rate only when not 1×, kept even when the net charge is 0:00. */
export function chargeLine(job: ChargeJob, targetName: string): string | null {
  const charged = chargedSeconds(job);
  if (charged == null) return null;
  const rate = chargeMultiplier(job);
  return `${fmtSeconds(charged)}${rate != null && rate !== 1 ? ` · ${targetName} ${fmtRate(rate)}` : ""}`;
}
/** Only authoritative ledger fields support "not charged" or "refunded". */
export function failureLabel(job: FailJob): string {
  if (job.billing_refunded === true && (job.consumed_minutes ?? 0) > 0) return "Didn’t finish · partly refunded";
  if (job.billing_refunded === true) return "Didn’t finish · refunded";
  if (job.billing_released === true) return "Didn’t finish · not charged";
  return "Didn’t finish · checking balance";
}
