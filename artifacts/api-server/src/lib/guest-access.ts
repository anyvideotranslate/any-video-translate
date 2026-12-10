import { createHmac, timingSafeEqual } from "node:crypto";
import { pool } from "@workspace/db";
import { welcomeMinutes } from "./promo-minutes";
import { assertSecondsBilling } from "./billing-units";

export const isGuestIdentity = (id: string) => /^guest_[a-f0-9]{64}$/.test(id);
const secret = () => {
  if (!process.env.SESSION_SECRET) throw new Error("Guest trial is not configured.");
  return process.env.SESSION_SECRET;
};
const sign = (value: string) => createHmac("sha256", secret()).update(value).digest("hex");

export function guestIdentity(deviceId: string): string {
  if (!/^[a-zA-Z0-9:_-]{8,128}$/.test(deviceId)) {
    throw Object.assign(new Error("A valid device identifier is required."), { statusCode: 400 });
  }
  return `guest_${sign(`translation-guest-device-v1:${deviceId}`)}`;
}

/** A separate zero-funded identity cannot read the transferred guest's Library. */
export function returningGuestIdentity(id: string): string {
  if (!isGuestIdentity(id)) throw new Error("Invalid guest identity.");
  return `guest_${sign(`translation-returning-guest-v1:${id}`)}`;
}

export function issueGuestToken(id: string, now = Date.now(), trialTransferred = false): string {
  if (!isGuestIdentity(id)) throw new Error("Invalid guest identity.");
  const payload = Buffer.from(JSON.stringify({ id, expires: now + 30 * 86400000,
    ...(trialTransferred ? { trialTransferred: true } : {}) })).toString("base64url");
  return `avtguest.${payload}.${sign(`translation-guest-token-v1:${payload}`)}`;
}

export function guestTokenWasTransferred(token: unknown): boolean {
  if (!verifyGuestToken(token)) return false;
  return JSON.parse(Buffer.from((token as string).split(".")[1], "base64url").toString()).trialTransferred === true;
}

export function verifyGuestToken(token: unknown, now = Date.now()): string | null {
  if (typeof token !== "string" || token.length > 1024) return null;
  const [prefix, payload, signature, extra] = token.split(".");
  if (prefix !== "avtguest" || !payload || !/^[a-f0-9]{64}$/.test(signature ?? "") || extra) return null;
  try {
    const expected = sign(`translation-guest-token-v1:${payload}`);
    if (!timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) return null;
    const data = JSON.parse(Buffer.from(payload, "base64url").toString());
    if (!isGuestIdentity(data.id) || !Number.isSafeInteger(data.expires) ||
        data.expires <= now || data.expires > now + 30 * 86400000) return null;
    return data.id;
  } catch {
    return null;
  }
}

/** Shares the original starter-claim uniqueness and device lock with sign-in. */
export async function claimGuestTrial(deviceId: string): Promise<{ id: string; giftGranted: boolean }> {
  await assertSecondsBilling();
  const id = guestIdentity(deviceId);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`translation-device:${deviceId}`]);
    const inserted = await client.query(
      `INSERT INTO translation_starter_grants (user_id, device_id, status, guest_remaining_minutes, granted_minutes)
       VALUES ($1, $2, 'granted', $3, $3) ON CONFLICT DO NOTHING RETURNING user_id`,
      [id, deviceId, await welcomeMinutes(client)],
    );
    await client.query("COMMIT");
    // If a signed-in account already claimed this device, the guest identity
    // has no balance. Do not overwrite or recreate that claim.
    return { id, giftGranted: inserted.rows.length === 1 };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function readGuestMinutes(id: string, client: {
  query<T>(sql: string, values?: any[]): Promise<{ rows: T[] }>;
} = pool): Promise<number> {
  const result = await client.query<{ guest_remaining_minutes: number }>(
    "SELECT guest_remaining_minutes FROM translation_starter_grants WHERE user_id = $1",
    [id],
  );
  return result.rows[0]?.guest_remaining_minutes ?? 0;
}
