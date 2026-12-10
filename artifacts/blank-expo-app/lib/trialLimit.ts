// Trial-limit errors: exact copy, no retry, Buy minutes only.
export const TRIAL_INDIVIDUAL_MESSAGE = 'You’ve used today’s free translations. Buy minutes to keep going, or come back tomorrow.';
export const TRIAL_SITE_MESSAGE = 'Free translations are temporarily paused because today’s service limit has been reached. Buy minutes to keep going, or come back tomorrow.';
export const TRIAL_LIMIT_CODES = ['trial_account_limit', 'trial_device_limit', 'trial_site_limit'] as const;

/** Exact message for a backend trial-limit code, or null. */
export function trialLimitMessageForCode(code: unknown): string | null {
  if (code === 'trial_site_limit') return TRIAL_SITE_MESSAGE;
  if (code === 'trial_account_limit' || code === 'trial_device_limit') return TRIAL_INDIVIDUAL_MESSAGE;
  return null;
}
/** Reads a JSON error body ({ code } or nested { error: { code } }) for a trial-limit code. */
export function trialLimitMessageFromBody(body: unknown): string | null {
  if (!body || typeof body !== 'object') return null;
  const b = body as { code?: unknown; error?: unknown; detail?: unknown };
  const nested = (v: unknown) => (v && typeof v === 'object' ? (v as { code?: unknown }).code : undefined);
  return trialLimitMessageForCode(b.code) ?? trialLimitMessageForCode(nested(b.error)) ?? trialLimitMessageForCode(nested(b.detail));
}
/** Fallback when the code was lost: identify the exact messages. */
export function isTrialLimitMessage(text: string | null | undefined): boolean {
  const t = (text ?? '').trim();
  return t === TRIAL_INDIVIDUAL_MESSAGE || t === TRIAL_SITE_MESSAGE;
}
