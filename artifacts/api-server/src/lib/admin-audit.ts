import type { Request, Response } from "express";
import { pool } from "@workspace/db";
import { logger } from "./logger";

const paths = new Set([
  "/users", "/users/:id", "/translation-test", "/sign-in", "/audit",
  "/african/settings", "/african/accounts", "/african/welcome", "/african/grants", "/african/jobs",
  "/translation-feedback", "/translation-feedback/summary", "/translation-feedback/email-settings",
  "/provider-alerts", "/provider-alerts/data", "/provider-alerts/settings",
  "/trial-limits", "/trial-limits/data", "/trial-limits/settings",
]);

/** Store neither tokens, headers, query strings nor arbitrary attacker paths. */
export async function beginAdminRequest(req: Request, res: Response, userId: string | null, sessionId: string | null) {
  const candidate = req.path.replace(/^\/users\/[^/]+$/, "/users/:id");
  const path = "/api/admin" + (paths.has(candidate) ? candidate : "/unknown");
  const result = await pool.query<{ id: string }>(
    `INSERT INTO admin_audit_log(event_type,user_id,session_id,method,path)
     VALUES('request',$1,$2,$3,$4) RETURNING id`, [userId,sessionId,req.method,path]);
  const id = result.rows[0].id;
  let finished = false;
  const complete = () => {
    if (finished) return;
    finished = true;
    const status = res.writableFinished ? res.statusCode : 499;
    void pool.query("UPDATE admin_audit_log SET status_code=$2,completed_at=now() WHERE id=$1", [id,status])
      .catch(error => logger.error({ error, auditId:id, status }, "Admin audit completion failed; request start remains recorded."));
  };
  res.once("finish",complete);
  res.once("close",complete);
  return id;
}

export async function authorizeAdminAudit(id: string, userId: string, sessionId: string, email: string, body: unknown) {
  const details: Record<string, string | number | boolean> = {};
  // Only administration fields; passwords, auth tokens and media never enter the log.
  if (body && typeof body === "object") {
    const value = body as Record<string, unknown>;
    for (const field of ["id","email","minutes","dailyMinutes","enabled","note","sender","sendSetupEmail"]) {
      const item = value[field];
      if (typeof item === "string") details[field] = item.slice(0,500);
      else if (typeof item === "boolean" || (typeof item === "number" && Number.isFinite(item))) details[field] = item;
    }
  }
  await pool.query("UPDATE admin_audit_log SET actor_email=$2,details=$3 WHERE id=$1", [id,email,JSON.stringify(details)]);
  await pool.query(`INSERT INTO admin_audit_log(event_type,user_id,session_id,actor_email,method,path,status_code,completed_at)
    VALUES('sign_in',$1,$2,$3,'AUTH','/api/admin/sign-in',200,now()) ON CONFLICT DO NOTHING`, [userId,sessionId,email]);
}
