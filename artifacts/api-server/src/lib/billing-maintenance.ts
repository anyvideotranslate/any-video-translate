import type { RequestHandler } from "express";
import { billingConfiguration } from "./billing-units";

export const BILLING_MAINTENANCE_MESSAGE =
  "We’re upgrading billing. Translations will be back in a few minutes.";

// Reads, authentication, saved output and cancellation remain available.
// Gift/redemption writes are deferred, not consumed: they would change the
// backup while the currency is frozen. Sign-up itself is a Clerk operation.
export function isBillingWrite(method: string, pathname: string): boolean {
  if (["GET", "HEAD", "OPTIONS"].includes(method.toUpperCase())) return false;
  let path: string;
  try { path = decodeURIComponent(pathname).toLowerCase().replace(/\/+$/, ""); }
  catch { return true; }
  if (path.startsWith("/translation/")) {
    return !/^\/translation\/jobs\/[a-f0-9]{32}\/stop$/.test(path);
  }
  return path === "/web/quote" || path.startsWith("/credits") ||
    path === "/guest/session" ||
    /^\/admin\/(promo|tester|credit|welcome)/.test(path) ||
    /^\/admin\/african\/(welcome|grants|tester-codes)(\/|$)/.test(path);
}

export function maintenanceResponse(res: Parameters<RequestHandler>[1]) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Retry-After", "15");
  res.status(503).json({
    code: "billing_maintenance",
    error: BILLING_MAINTENANCE_MESSAGE,
    detail: BILLING_MAINTENANCE_MESSAGE,
    financialReady: false,
  });
}

function gate(prefix: string): RequestHandler { return async (req, res, next) => {
  // Admin requests first pass their existing verified-owner/audit guard.
  if (!prefix && /^\/admin(?:\/|$)/i.test(req.path)) { next(); return; }
  if (!isBillingWrite(req.method, prefix + req.path)) { next(); return; }
  try {
    if (!(await billingConfiguration()).active) { maintenanceResponse(res); return; }
    next();
  } catch {
    // A failed settings read must never let a cost-bearing request through.
    maintenanceResponse(res);
  }
}; }
export const billingMaintenanceGate = gate("");
export const adminBillingMaintenanceGate = gate("/admin");

export const billingStatus: RequestHandler = async (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  try {
    const configuration = await billingConfiguration();
    res.json({ paused: !configuration.active, unitVersion: configuration.version,
      message: !configuration.active ? BILLING_MAINTENANCE_MESSAGE : null });
  } catch {
    res.status(503).json({ paused: true, message: BILLING_MAINTENANCE_MESSAGE });
  }
};
