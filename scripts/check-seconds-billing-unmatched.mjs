// Read-only pre-cutover inventory. Never creates, grants, debits or converts.
import { readFile, writeFile } from "node:fs/promises";
import { getCustomer, listPurchases, listVirtualCurrenciesBalances } from "@replit/revenuecat-sdk";
import { getUncachableRevenueCatClient } from "./revenueCatClient.mjs";

const root = ".migration-backup/seconds-billing/";
const db = JSON.parse(await readFile(root + "production-before.json", "utf8"));
const provider = JSON.parse(await readFile(root + "revenuecat-with-sandbox-before.json", "utf8"));
if (!provider.complete) throw new Error("Provider snapshot is incomplete.");
const productionIds = new Set(Object.values(db).filter(Array.isArray)
  .flatMap(rows => rows.map(row => row.user_id)).filter(Boolean));
const project_id = process.env.REVENUECAT_PROJECT_ID;
if (!project_id) throw new Error("RevenueCat project is not configured.");
const client = getUncachableRevenueCatClient();

async function all(fn, path, query = {}) {
  const items = [], seen = new Set();
  let cursor;
  do {
    const result = await fn({ client, path, query: {
      limit: 100, ...query, ...(cursor ? { starting_after: cursor } : {}),
    } });
    if (result.error || !result.data || !Array.isArray(result.data.items))
      throw new Error(`Provider read failed (HTTP ${result.response?.status ?? "unknown"}).`);
    items.push(...result.data.items);
    if (!result.data.next_page) return items;
    cursor = new URL(result.data.next_page, "https://api.revenuecat.com").searchParams.get("starting_after");
    if (!cursor || seen.has(cursor)) throw new Error("Unsafe provider pagination.");
    seen.add(cursor);
  } while (true);
}

const rows = [];
for (const wallet of provider.customers.filter(c => !productionIds.has(c.id))) {
  const path = { project_id, customer_id: wallet.id };
  const result = await getCustomer({ client, path });
  if (result.error || !result.data)
    throw new Error(`Customer read failed (HTTP ${result.response?.status ?? "unknown"}).`);
  const customer = result.data;
  const [balances, productionPurchases, sandboxPurchases] = await Promise.all([
    all(listVirtualCurrenciesBalances, path),
    all(listPurchases, path, { environment: "production" }),
    all(listPurchases, path, { environment: "sandbox" }),
  ]);
  const matches = balances.filter(b => b.currency_code === "minutes");
  if (matches.length > 1) throw new Error("Duplicate currency wallet.");
  const amount = matches.length ? Number(matches[0].balance) : 0;
  if (!Number.isSafeInteger(amount) || amount < 0) throw new Error("Invalid wallet amount.");
  // The v2 customer API exposes first_seen_at, not account creation time.
  const timestamp = customer.first_seen_at;
  const createdAt = typeof timestamp === "number"
    ? new Date(timestamp).toISOString()
    : typeof timestamp === "string" && Number.isFinite(Date.parse(timestamp))
      ? new Date(timestamp).toISOString() : null;
  rows.push({
    id: wallet.id, account_created_at: null, revenuecat_first_seen_at: createdAt,
    environment: productionPurchases.length && sandboxPurchases.length ? "production and sandbox purchase evidence"
      : productionPurchases.length ? "production purchase evidence"
      : sandboxPurchases.length ? "sandbox purchase evidence" : "unknown — no purchases in either environment",
    balance_minutes: amount, expected_seconds: amount * 60,
    production_purchase_count: productionPurchases.length,
    sandbox_purchase_count: sandboxPurchases.length,
  });
}
const report = { captured_at: new Date().toISOString(),
  production_linkage_snapshot_at: db.captured_at, read_only: true, rows,
  total_minutes: rows.reduce((sum, row) => sum + row.balance_minutes, 0) };
const path = `${root}unmatched-inventory-${Date.now()}.json`;
await writeFile(path, JSON.stringify(report, null, 2), { mode: 0o600, flag: "wx" });
console.log(JSON.stringify(report, null, 2));
