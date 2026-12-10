// Read-only provider inspection. Never grants, adjusts, creates, or purchases.
import { mkdir, writeFile } from "node:fs/promises";
import { listCustomers, listProducts, listVirtualCurrencies, listVirtualCurrenciesBalances,
  listPurchases, listWebhookIntegrations } from "@replit/revenuecat-sdk";
import { getUncachableRevenueCatClient } from "./revenueCatClient.mjs";

const project_id = process.env.REVENUECAT_PROJECT_ID;
if (!project_id) throw new Error("REVENUECAT_PROJECT_ID is not configured.");
const client = getUncachableRevenueCatClient();
const folder = ".migration-backup/seconds-billing";
await mkdir(folder, { recursive: true, mode: 0o700 });
const snapshot = { captured_at: new Date().toISOString(), complete: false,
  unit_version: 1, currencies: [], products: [], customers: [], webhooks: [], errors: [] };

async function all(fn, path, query = {}) {
  const items = [];
  let cursor;
  const seen = new Set();
  do {
    const r = await fn({ client, path, query: { limit: 100, ...query, ...(cursor ? { starting_after: cursor } : {}) } });
    if (r.error || !r.data) throw new Error(`Provider read failed (HTTP ${r.response?.status ?? "unknown"}).`);
    if (!Array.isArray(r.data.items)) throw new Error("Provider returned an unexpected list.");
    items.push(...r.data.items);
    if (!r.data.next_page) return items;
    cursor = new URL(r.data.next_page, "https://api.revenuecat.com").searchParams.get("starting_after");
    if (!cursor || seen.has(cursor)) throw new Error("Provider pagination cannot be completed safely.");
    seen.add(cursor);
  } while (true);
}

for (const [name, fn] of [
  ["currencies", listVirtualCurrencies], ["products", listProducts], ["webhooks", listWebhookIntegrations],
]) {
  try { snapshot[name] = await all(fn, { project_id }); }
  catch (e) { snapshot.errors.push({ scope: name, message: e.message }); }
}
try {
  const customers = await all(listCustomers, { project_id });
  for (const c of customers) {
    const balances = await all(listVirtualCurrenciesBalances, { project_id, customer_id: c.id });
    const purchases = await all(listPurchases, { project_id, customer_id: c.id }, { environment: "production" });
    const sandboxPurchases = await all(listPurchases, { project_id, customer_id: c.id }, { environment: "sandbox" });
    snapshot.customers.push({ id: c.id, balances, purchases, sandboxPurchases });
  }
} catch (e) { snapshot.errors.push({ scope: "customer_balances_and_purchases", message: e.message }); }
snapshot.complete = snapshot.errors.length === 0;
const output = process.argv[2] ?? `${folder}/revenuecat-before.json`;
if (!output.startsWith(`${folder}/`) || !output.endsWith(".json")) throw new Error("Snapshots must remain in the private backup directory.");
await writeFile(output, JSON.stringify(snapshot, null, 2), { mode: 0o600, flag: "wx" });
// Only aggregate/status information is logged; customer records stay private.
console.log(JSON.stringify({
  complete: snapshot.complete, currencies: snapshot.currencies.length, products: snapshot.products.length,
  customers: snapshot.customers.length, webhookIntegrations: snapshot.webhooks.length, errors: snapshot.errors,
}, null, 2));
if (!snapshot.complete) process.exitCode = 1;
