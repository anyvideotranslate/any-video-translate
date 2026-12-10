/** Retry reads after an outage, never authentication/permission failures. */
export function isRecoverableServiceError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  if ("status" in error && typeof error.status === "number") {
    return error.status === 408 || error.status === 429 || error.status >= 500;
  }
  return error instanceof TypeError || error instanceof SyntaxError;
}

export function serviceErrorDetail(error: unknown): string {
  if (!error || typeof error !== "object") return "";
  const status = "status" in error && typeof error.status === "number" ? error.status : null;
  if (status === 401) return "Your sign-in session could not be verified. Reload the page to refresh it.";
  if (status === 403) return "Access was denied. This is not a minutes-balance problem.";
  const message = error instanceof Error ? error.message : "";
  return status && message ? `${message} (HTTP ${status})` : "";
}

export function failedReadRecoveryInterval(query: { state: { status: string; error: unknown } }): number | false {
  return query.state.status === "error" && isRecoverableServiceError(query.state.error) ? 5000 : false;
}
