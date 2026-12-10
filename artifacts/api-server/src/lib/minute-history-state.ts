import { createHash } from "node:crypto";

export type HistoryItem = {
  date: string; description: string; minutes: number;
  status: "Completed" | "Failed" | "Cancelled" | "Refunded"; reference: string;
  entryType?: "conversion";
};
export type HistorySource = Omit<HistoryItem, "reference"> & { kind: string; sourceId: string };
export function minuteReference(userId: string, kind: string, sourceId: string) {
  return `AVT-${createHash("md5").update(`${userId}:${kind}:${sourceId}`).digest("hex").slice(0, 12).toUpperCase()}`;
}
export type ReservationHistoryRow = {
  job_id: string; status: string; minutes: number; billing_exempt: boolean;
  promo_minutes: number; promo_debited: boolean; refunded_paid_minutes: number | null;
  refunded_at: Date | string | null; created_at: Date | string;
  state: { filename?: string; stage?: string; error?: string; partial?: boolean } | null;
};
export function reservationHistory(row: ReservationHistoryRow): HistorySource[] {
  const file = row.state?.filename || "Translation (file name unavailable)";
  const date = new Date(row.created_at).toISOString();
  const result: HistorySource[] = [];
  if (row.status === "settled") {
    result.push({ kind: "translation", sourceId: row.job_id, date, description: file,
      minutes: row.billing_exempt ? 0 : -row.minutes, status: row.state?.partial ? "Cancelled" : "Completed" });
  } else if (row.status === "cancelled" || row.status === "released") {
    const failed = Boolean(row.state?.error) && !row.state?.error?.startsWith("Translation cancelled");
    const cancelled = row.status === "cancelled" || row.state?.stage === "removed" ||
      row.state?.error?.startsWith("Translation cancelled");
    // A released hold alone does not tell us whether the job failed or was cancelled.
    if (failed || cancelled) {
      // Old cancelled rows have no evidence of a paid debit/refund: do not invent one.
      const debit = !row.billing_exempt
        ? (row.refunded_paid_minutes ?? 0) + (row.promo_debited ? row.promo_minutes : 0) : 0;
      result.push({ kind: "translation", sourceId: row.job_id, date, description: file,
        minutes: debit ? -debit : 0, status: failed ? "Failed" : "Cancelled" });
    }
  }
  if (row.refunded_paid_minutes !== null && row.refunded_paid_minutes > 0 && row.refunded_at) {
    result.push({ kind: "refund", sourceId: row.job_id, date: new Date(row.refunded_at).toISOString(),
      description: `Refund · ${file}`, minutes: row.refunded_paid_minutes, status: "Refunded" });
  }
  return result;
}

export function purchaseHistory(purchase: Record<string, unknown>, storeId: string): HistorySource | null {
  const match = /^avt_minutes_(15|60b?|150|400|10|200|500)(?::.*)?$/.exec(storeId);
  if (!match) return null; // Unknown products must not manufacture a minute grant.
  const amount = Number(match[1].replace("b", ""));
  const quantity = purchase.quantity;
  if (typeof purchase.id !== "string" || typeof purchase.purchased_at !== "number" ||
      !Number.isSafeInteger(quantity) || Number(quantity) < 1 ||
      !["owned", "refunded"].includes(String(purchase.status))) {
    throw new Error("Invalid purchase history response.");
  }
  const refunded = purchase.status === "refunded";
  return { kind: "purchase", sourceId: purchase.id,
    date: new Date(purchase.purchased_at).toISOString(),
    description: refunded
      ? `${amount}-minute pack · payment refunded (purchase date; minute reversal not reported)`
      : `${amount}-minute pack${Number(quantity) > 1 ? ` × ${quantity}` : ""}`,
    minutes: refunded ? 0 : amount * Number(quantity),
    status: refunded ? "Refunded" : "Completed" };
}
