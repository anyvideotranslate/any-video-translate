import { createHash } from "node:crypto";
import { pool } from "@workspace/db";
import { assertSecondsBilling, TESTER_SECONDS } from "./billing-units";
import { withAccountAdvisoryLock } from "./account-state";

export function testerCodeHash(raw: string) {
  const code = raw.trim().toUpperCase().replace(/[-\s]/g, "");
  if (!/^[A-Z0-9]{16,64}$/.test(code)) throw Object.assign(new Error("Enter a valid tester code."), { statusCode: 400 });
  return createHash("sha256").update(code).digest("hex");
}
export async function issueTesterCode(id: string, code: string, maxUses: number, adminId: string, adminEmail: string) {
  await assertSecondsBilling();
  if (!/^[a-f0-9-]{36}$/.test(id) || !Number.isSafeInteger(maxUses) || maxUses < 1 || maxUses > 1000)
    throw Object.assign(new Error("Use a request ID and 1–1,000 redemptions."), { statusCode: 400 });
  const hash = testerCodeHash(code);
  await pool.query(`INSERT INTO translation_tester_codes(id,code_hash,max_uses,admin_id,admin_email)
    VALUES($1,$2,$3,$4,$5) ON CONFLICT(id) DO NOTHING`, [id,hash,maxUses,adminId,adminEmail]);
  const result = await pool.query("SELECT code_hash,max_uses,admin_id FROM translation_tester_codes WHERE id=$1", [id]);
  const row = result.rows[0];
  if (!row || row.code_hash !== hash || row.max_uses !== maxUses || row.admin_id !== adminId)
    throw Object.assign(new Error("That request ID already belongs to another code."), { statusCode: 409 });
  return { issued: true, seconds: TESTER_SECONDS, expiresInDays: 30 };
}
export async function redeemTesterCode(userId: string, email: string, raw: string) {
  await assertSecondsBilling();
  const hash = testerCodeHash(raw);
  return withAccountAdvisoryLock(userId, async client => {
    await client.query("BEGIN");
    try {
      if ((await client.query("SELECT 1 FROM account_deletion_state WHERE user_id=$1", [userId])).rows.length)
        throw Object.assign(new Error("This account is unavailable."), { statusCode: 403 });
      const codes = await client.query<{id:string;expires_at:Date;uses:number;max_uses:number;admin_id:string;admin_email:string}>(
        `SELECT * FROM translation_tester_codes WHERE code_hash=$1 FOR UPDATE`, [hash]);
      const code = codes.rows[0];
      if (!code) throw Object.assign(new Error("Tester code not found."), { statusCode: 400 });
      const prior = await client.query("SELECT grant_id FROM translation_tester_redemptions WHERE code_id=$1 AND user_id=$2", [code.id,userId]);
      if (prior.rows.length) { await client.query("COMMIT"); return { redeemed: false, alreadyRedeemed: true, seconds: TESTER_SECONDS }; }
      if (new Date(code.expires_at).getTime() <= Date.now() || code.uses >= code.max_uses)
        throw Object.assign(new Error("This tester code has expired or reached its limit."), { statusCode: 409 });
      const grantId = `tester-${createHash("sha256").update(`${code.id}:${userId}`).digest("hex").slice(0,32)}`;
      await client.query(`INSERT INTO translation_promo_grants(id,user_id,email,minutes,remaining_minutes,admin_id,admin_email,note)
        VALUES($1,$2,$3,$4,$4,$5,$6,'Tester code — 30 minutes')`,
        [grantId,userId,email,TESTER_SECONDS,code.admin_id,code.admin_email]);
      await client.query("INSERT INTO translation_tester_redemptions(code_id,user_id,grant_id) VALUES($1,$2,$3)", [code.id,userId,grantId]);
      await client.query("UPDATE translation_tester_codes SET uses=uses+1 WHERE id=$1", [code.id]);
      await client.query("COMMIT");
      return { redeemed: true, alreadyRedeemed: false, seconds: TESTER_SECONDS };
    } catch (error) { await client.query("ROLLBACK"); throw error; }
  });
}
