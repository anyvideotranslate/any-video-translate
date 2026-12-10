/** Public messages only: never display provider payloads or raw Clerk errors. */
export function authCodes(error: unknown): string[] {
  if (!error || typeof error !== 'object') return [];
  const e = error as { code?: string; errors?: { code?: string }[] };
  return [e.code, ...(Array.isArray(e.errors) ? e.errors : []).map(item => item?.code)]
    .filter((v): v is string => typeof v === 'string' && !!v);
}

export function friendlyAuthError(error: unknown, fallback: string): string {
  const codes = authCodes(error).join(' ').toLowerCase();
  if (/expired/.test(codes)) return 'That code has expired. Request a new code and try again.';
  if (/verification_failed|incorrect_code|invalid_code|form_code_incorrect/.test(codes)) return 'That code is not correct. Check it and try again.';
  if (/password_incorrect|form_password/.test(codes)) return 'That password was not accepted. Try again or use Forgot password.';
  if (/too_many|rate_limit/.test(codes)) return 'Too many attempts. Please wait a moment before trying again.';
  if (/network|fetch|connection/.test(codes) ||
      (error instanceof Error && /network|fetch|connection|internet/i.test(error.message))) {
    return 'Could not connect. Check your internet connection and try again.';
  }
  return fallback;
}
