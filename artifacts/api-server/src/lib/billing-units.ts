import { pool } from "@workspace/db";

export const BILLING_UNIT_VERSION = 2;
export const SIGNUP_SECONDS = 300;
export const TESTER_SECONDS = 1800;
export function formatSeconds(value: number): string {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error("Invalid seconds.");
  return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, "0")}`;
}
export function secondsCharge(duration: number, combinedRate: number): number {
  if (!Number.isFinite(duration) || duration <= 0 || !Number.isFinite(combinedRate) || combinedRate <= 0)
    throw new Error("Invalid duration or rate.");
  return Math.max(5, Math.ceil(Math.max(5, Math.ceil(duration)) * combinedRate));
}
// JSON projection also works before the approved schema is applied. No DDL,
// default seeding, automatic conversion or provider mutations happen here.
export async function billingConfiguration(client: Pick<typeof pool, "query"> = pool) {
  const result = await client.query<{ version: string | null; state: string | null; cutover_at: string | null }>(
    `SELECT to_jsonb(s)->>'unit_version' AS version,
      to_jsonb(s)->>'financial_state' AS state,
      to_jsonb(s)->>'seconds_cutover_at' AS cutover_at FROM translation_credit_settings s WHERE id=1`);
  const version = Number(result.rows[0]?.version ?? 1);
  if (![1, 2].includes(version)) throw new Error("Unknown billing unit version.");
  return { version, active: version === 2 && result.rows[0]?.state === "active",
    paused: result.rows[0]?.state === "paused",
    cutoverAt: result.rows[0]?.cutover_at ?? null };
}
export async function assertSecondsBilling() {
  if (!(await billingConfiguration()).active)
    throw Object.assign(new Error("Seconds billing is awaiting its approved cutover. Your balance is unchanged."),
      { statusCode: 503 });
}
