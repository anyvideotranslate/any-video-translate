import { pool } from "@workspace/db";
import { accountAdvisoryKey } from "./account-state";
import { assertSecondsBilling, formatSeconds } from "./billing-units";
import { isGuestIdentity } from "./guest-access";

const busy = () => Object.assign(new Error("Finish or cancel your guest translation before moving it into your account."), { statusCode: 409 });
export async function guestTransferOwner(guestId: string): Promise<string | null> {
  const result = await pool.query<{ user_id: string }>("SELECT user_id FROM guest_account_transfers WHERE guest_id=$1", [guestId]);
  return result.rows[0]?.user_id ?? null;
}
export async function transferredGuestIds(userId: string): Promise<string[]> {
  const result = await pool.query<{ guest_id: string }>("SELECT guest_id FROM guest_account_transfers WHERE user_id=$1", [userId]);
  return result.rows.map(r => r.guest_id);
}

/** One SQL transaction moves funds. No remote currency grant or new gift. */
export async function transferGuest(guestId: string, userId: string) {
  if (!isGuestIdentity(guestId) || isGuestIdentity(userId)) throw new Error("Invalid transfer identities.");
  await assertSecondsBilling();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // Same locks as billing and account deletion, always on ONE pool client.
    for (const key of [accountAdvisoryKey(guestId), accountAdvisoryKey(userId)].sort()) {
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [key]);
    }
    const deleted = await client.query("SELECT user_id FROM account_deletion_state WHERE user_id=ANY($1::text[])", [[guestId, userId]]);
    if (deleted.rows.length) throw Object.assign(new Error("This account is unavailable."), { statusCode: 403 });
    const previous = await client.query<{ user_id: string; seconds: number }>("SELECT user_id,seconds FROM guest_account_transfers WHERE guest_id=$1", [guestId]);
    if (previous.rows[0]) {
      if (previous.rows[0].user_id !== userId) throw Object.assign(new Error("This guest Library already belongs to another account."), { statusCode: 409 });
      await client.query("COMMIT");
      return { transferred: false, seconds: previous.rows[0].seconds };
    }
    const holds = await client.query(`SELECT job_id FROM translation_credit_reservations
      WHERE user_id=$1 AND status NOT IN ('settled','released','cancelled')`, [guestId]);
    if (holds.rows.length) throw busy();
    const claim = await client.query<{ guest_remaining_minutes: number; device_id: string }>(
      "SELECT guest_remaining_minutes,device_id FROM translation_starter_grants WHERE user_id=$1 FOR UPDATE", [guestId]);
    const row = claim.rows[0];
    const seconds = row?.guest_remaining_minutes ?? 0;
    if (!Number.isSafeInteger(seconds) || seconds < 0 || seconds > 600000) throw new Error("Invalid guest balance.");
    if (row) {
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`translation-device:${row.device_id}`]);
    }
    await client.query("INSERT INTO guest_account_transfers(guest_id,user_id,seconds) VALUES($1,$2,$3)", [guestId, userId, seconds]);
    if (seconds) {
      await client.query(`INSERT INTO translation_promo_grants
        (id,user_id,email,minutes,remaining_minutes,admin_id,admin_email,note,expires_at)
        VALUES($1,$2,'',$3,$3,'system:guest-transfer','','Existing guest funds transferred; not a new signup gift',NULL)`,
      [`guest-transfer:${guestId}`, userId, seconds]);
    }
    await client.query("UPDATE translation_starter_grants SET guest_remaining_minutes=0,updated_at=now() WHERE user_id=$1", [guestId]);
    // Preserve the original device claim. The account sentinel suppresses a
    // second signup gift, including on a different device, without replacing
    // an account's previous gift or changing its purchased balance.
    await client.query(`INSERT INTO translation_starter_grants(user_id,device_id,status,granted_minutes)
      VALUES($1,$2,'granted',0) ON CONFLICT DO NOTHING`, [userId, `guest-transfer-account:${userId}`]);
    await client.query("COMMIT");
    return { transferred: true, seconds };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally { client.release(); }
}

export function transferConfirmation(seconds: number): string {
  const value = seconds % 60 === 0 ? String(seconds / 60) : formatSeconds(seconds);
  return `Your ${value} free minutes and videos are now in your account.`;
}
