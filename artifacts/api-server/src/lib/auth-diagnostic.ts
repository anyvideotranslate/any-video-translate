const steps = new Set(["browser_open", "return_to_app", "session_activation"]);
const statuses = new Set(["not_started", "unknown", "success", "cancel", "dismiss", "error", "locked", "opened"]);
export type AuthDiagnostic = {
  reference: string; step: string; clerkCodes: string[];
  oauthStatus: string; appVersion: string; buildNumber: string;
};
/** Explicit field projection: never store an error object, URL, token or email. */
export function sanitizeAuthDiagnostic(value: unknown): AuthDiagnostic | null {
  if (!value || typeof value !== "object") return null;
  const d = value as Record<string, unknown>;
  if (typeof d.reference !== "string" || !/^AVT-[A-F0-9]{12}$/.test(d.reference) ||
      !steps.has(String(d.step)) || !statuses.has(String(d.oauthStatus)) ||
      typeof d.appVersion !== "string" || !/^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(d.appVersion) ||
      typeof d.buildNumber !== "string" || !/^\d{1,9}$/.test(d.buildNumber)) return null;
  const codes = Array.isArray(d.clerkCodes) ? d.clerkCodes.filter((c): c is string =>
    typeof c === "string" && /^(?:(?:form|oauth|strategy|session|sign_in|sign_up|external_account|api|network|unknown|redirect|native|verification|access|resource|client|not|too|captcha|rate|browser)_[a-z0-9_]{1,70}|ERR_[A-Z0-9_]{1,70})$/.test(c)).slice(0, 6) : [];
  return { reference: d.reference, step: String(d.step), clerkCodes: codes,
    oauthStatus: String(d.oauthStatus), appVersion: d.appVersion, buildNumber: d.buildNumber };
}
