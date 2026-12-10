/** User-facing translation failure copy. Never surfaces provider, HTTP or stack text. */
export const NO_CHARGE_MESSAGE = "We couldn't finish this translation. You weren't charged.";
export const REFUNDED_MESSAGE = "We couldn't finish this translation. Unused minutes in this translation refunded.";
export const PARTLY_REFUNDED_MESSAGE = "We couldn't finish this translation. Unused minutes in this translation refunded.";
export const MEDIA_GONE_MESSAGE = "The original file has been deleted, so this one can’t be tried again. Start a new one instead.";
export const CHECKING_BALANCE_MESSAGE = "We couldn't finish this translation. We’re checking your balance.";
export const RETRY_FAILED_MESSAGE = "We couldn’t restart this translation just now. Please try again in a moment.";
export const RETRY_UNCERTAIN_MESSAGE = "We couldn’t confirm whether the retry started. Check your library before trying again.";
export const GENERIC_ERROR = "Something went wrong on our side. Please try again in a moment.";

type FailureFields = { job_id: string; billing_released?: boolean | null; billing_checked?: boolean | null; billing_refunded?: boolean | null; consumed_minutes?: number | null; support_reference?: string | null };

/** Failed but the billing release is still settling: keep checking status (never restart). Absent field = legacy terminal. */
export function billingPending(job: { stage?: string; billing_checked?: boolean | null } | null | undefined): boolean {
  return !!job && job.stage === "failed" && job.billing_checked === false;
}

export function supportReference(job: FailureFields): string {
  const ref = typeof job.support_reference === "string" ? job.support_reference.trim() : "";
  if (ref && !looksTechnical(ref) && ref.length <= 40) return ref;
  return "AVT-" + job.job_id.replace(/[^a-z0-9]/gi, "").slice(0, 8).toUpperCase();
}

export function failureMessage(job: FailureFields): string {
  if (job.billing_refunded === true && (job.consumed_minutes ?? 0) > 0) return PARTLY_REFUNDED_MESSAGE;
  if (job.billing_released === true) return NO_CHARGE_MESSAGE;
  if (job.billing_refunded === true) return REFUNDED_MESSAGE;
  return CHECKING_BALANCE_MESSAGE;
}

const TECHNICAL = [
  /\b(sarvam|spitch|intron|gemini|elevenlabs|openai|anthropic|deepgram|google ?cloud|vertex|whisper|ffmpeg|ffprobe|replicate|groq|azure|aws|s3|gcs|redis|postgres|sqlalchemy|httpx|requests|axios)\b/i,
  /\b(HTTP|status( code)?|error code)\s*[:#]?\s*[1-5]\d\d\b/i,
  /\b[45]\d\d\b.*\b(error|forbidden|unauthori[sz]ed|bad request|gateway|internal|unavailable|too many)\b/i,
  /\b(traceback|exception|crash(ed)?|worker|reset by peer|panic|segfault|killed|oom|out of memory|internal|upstream|backend|server error|stack ?trace|errno|econn\w*|etimedout|enotfound|socket|ssl|tls|timeout ?error|keyerror|valueerror|typeerror|runtimeerror|null pointer|undefined is not)\b/i,
  /\b(api[_ -]?key|token|quota|rate[_ -]?limit|resource[_ -]?exhausted|model|endpoint|payload|json|schema)\b/i,
  /[{}[\]<>]|https?:\/\/|\w+\.(py|ts|js):\d+|\bat \w+ \(/i,
  /Request failed \(\d+\)/i,
];
export function looksTechnical(text: string): boolean {
  return TECHNICAL.some((r) => r.test(text));
}
/** Only short, recognisably actionable validation/auth/file/cost text survives; everything else gets the fallback. */
const ACTIONABLE = /\b(choose|select|pick|sign in|sign-in|signed in|not enough minutes|buy minutes|add minutes|minutes? (left|remaining|available)|shorter|longer|under \d+ ?MB|\d+ ?MB|file|video|audio|recording|upload|language|duration|seconds? long|too (long|short|large|big)|unsupported format|format|cost|price|quote|balance|internet|reconnect)\b/i;
export function friendlyText(text: string | null | undefined, fallback = GENERIC_ERROR): string {
  const t = (text ?? "").trim();
  if (!t || t.length > 200 || looksTechnical(t) || !ACTIONABLE.test(t)) return fallback;
  return t;
}

/** Retry POST errors: definite server rejections vs. ambiguous network/5xx outcomes. */
export function retryErrorMessage(error: unknown): { message: string; uncertain: boolean } {
  const status = (error as { status?: number } | null)?.status;
  if (typeof status === "number" && status >= 400 && status < 500) {
    if (status === 401 || status === 403) return { message: "Please sign in again, then try once more.", uncertain: false };
    if (status === 404) return { message: "This translation is no longer available to retry. Start a new one instead.", uncertain: false };
    if (status === 409) return { message: RETRY_UNCERTAIN_MESSAGE, uncertain: true };
    const m = (error as Error).message;
    return { message: friendlyText(m, RETRY_FAILED_MESSAGE), uncertain: false };
  }
  // Network loss, timeouts and 5xx responses may have been accepted.
  return { message: RETRY_UNCERTAIN_MESSAGE, uncertain: true };
}

/** Translation-page load errors: keep sign-in/access guidance, drop HTTP codes and technical detail. */
export function friendlyServiceDetail(error: unknown): string {
  const status = (error as { status?: number } | null)?.status;
  if (status === 401) return "Your sign-in session could not be verified. Reload the page to refresh it.";
  if (status === 403) return "Access was denied. This is not a minutes-balance problem.";
  if (typeof status === "number" && status >= 400 && status < 500) return friendlyText((error as Error)?.message, "");
  return "";
}
