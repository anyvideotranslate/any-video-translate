import { pool } from "@workspace/db";
import { getRevenueCatPurchaseHistory } from "./revenuecat-credits";
import { minuteReference, reservationHistory, type HistorySource, type ReservationHistoryRow } from "./minute-history-state";
import { billingConfiguration, formatSeconds } from "./billing-units";

export async function getMinuteHistory(userId: string) {
  const client = await pool.connect();
  let version: number;
  const sources: HistorySource[] = [];
  try {
  await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
  await client.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('billing-currency-cutover-v2',0))");
  ({ version } = await billingConfiguration(client));
  const rows = await client.query<ReservationHistoryRow>(`SELECT r.*, h.state
    FROM translation_credit_reservations r LEFT JOIN translation_web_history h
    ON h.job_id=r.job_id AND h.user_id=r.user_id WHERE r.user_id=$1
    ORDER BY r.created_at DESC LIMIT 500`, [userId]);
  sources.push(...rows.rows.flatMap(reservationHistory));
  const starter = await client.query(`SELECT granted_minutes,created_at FROM translation_starter_grants
    WHERE user_id=$1 AND status='granted' AND granted_minutes>0 AND guest_remaining_minutes IS NULL`, [userId]);
  for (const row of starter.rows) sources.push({ kind: "welcome", sourceId: userId,
    date: new Date(row.created_at).toISOString(), description: "Welcome minutes",
    minutes: row.granted_minutes, status: "Completed" });
  const bonuses = await client.query<{id:string;minutes:number;created_at:Date}>(
    "SELECT id,minutes,created_at FROM translation_promo_grants WHERE user_id=$1", [userId]);
  for (const row of bonuses.rows) sources.push({kind:"bonus",sourceId:row.id,
    date:new Date(row.created_at).toISOString(),description:row.id.startsWith("guest-transfer:") ? "Guest free minutes transferred" : "Tester bonus minutes",
    minutes:row.minutes,status:"Completed"});
  if (version === 2) {
    const converted = await client.query(`SELECT operation_key,expected_amount,verified_at
      FROM billing_unit_conversions WHERE user_id=$1 AND status='verified'
      AND operation_key LIKE 'seconds-billing:v2:%:wallet:%'`, [userId]);
    for (const row of converted.rows) sources.push({kind:"conversion",sourceId:row.operation_key,
      date:new Date(row.verified_at).toISOString(),description:`Converted to seconds: ${formatSeconds(row.expected_amount)}`,
      minutes:0,status:"Completed",entryType:"conversion"});
  }
  await client.query("COMMIT");
  } catch(error) { await client.query("ROLLBACK"); throw error; }
  finally { client.release(); }
  let purchaseHistoryAvailable = true;
  const ledgerCount = sources.length;
  try { sources.push(...await getRevenueCatPurchaseHistory(userId)); }
  catch { purchaseHistoryAvailable = false; } // Explicitly disclosed, never an invented empty purchase list.
  const items = await Promise.all(sources.map(async (source, position) => {
    // Store pack descriptions are minutes by design; ledger amounts change
    // units during conversion. Normalize both to seconds at the API boundary.
    source = { ...source, minutes: source.minutes * (position >= ledgerCount || version === 1 ? 60 : 1) };
    const reference = minuteReference(userId, source.kind, source.sourceId);
    // Unique references fail closed on a collision, rather than pointing support to another account.
    await pool.query(`INSERT INTO minute_history_references(reference,user_id,kind,source_id)
      VALUES($1,$2,$3,$4) ON CONFLICT(user_id,kind,source_id) DO NOTHING`,
    [reference, userId, source.kind, source.sourceId]);
    const { kind: _kind, sourceId: _source, ...item } = source;
    return { ...item, reference };
  }));
  return { items: items.sort((a,b) => b.date.localeCompare(a.date)), purchaseHistoryAvailable, unit_version: 2 };
}
