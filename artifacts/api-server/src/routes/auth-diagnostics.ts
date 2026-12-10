import { Router } from "express";
import { pool } from "@workspace/db";
import { sanitizeAuthDiagnostic } from "../lib/auth-diagnostic";
const router = Router();
const windows = new Map<string, { count: number; until: number }>();
router.post("/", async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const now = Date.now();
  for (const [key, entry] of windows) if (entry.until < now) windows.delete(key);
  const key = req.socket.remoteAddress ?? "unknown";
  const entry = windows.get(key) ?? { count: 0, until: now + 3600000 };
  if (entry.count >= 60 || windows.size >= 10000) {
    res.status(429).json({ error: "Diagnostic reporting is temporarily busy." }); return;
  }
  const data = sanitizeAuthDiagnostic(req.body);
  if (!data) { res.status(400).json({ error: "Invalid diagnostic report." }); return; }
  entry.count++; windows.set(key, entry);
  try {
    await pool.query(`INSERT INTO native_auth_diagnostics(reference,step,clerk_codes,oauth_status,app_version,build_number)
      VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,
    [data.reference, data.step, JSON.stringify(data.clerkCodes), data.oauthStatus, data.appVersion, data.buildNumber]);
    // No private data; short retention, with bounded opportunistic cleanup.
    await pool.query("DELETE FROM native_auth_diagnostics WHERE created_at<now()-interval '30 days'");
    res.json({ recorded: true, reference: data.reference });
  } catch { res.status(503).json({ error: "Diagnostic reporting is temporarily unavailable." }); }
});
export default router;
