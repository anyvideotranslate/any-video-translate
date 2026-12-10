import { ReplitConnectors } from "@replit/connectors-sdk";
import { purchaseHistory, type HistorySource } from "./minute-history-state";
import { assertSecondsBilling, billingConfiguration } from "./billing-units";
import { pool } from "@workspace/db";

const connectors = new ReplitConnectors();
const currencyCode = process.env.REVENUECAT_MINUTES_CURRENCY_CODE ?? "minutes";

type JsonObject = Record<string, unknown>;

class RevenueCatApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

function requiredProjectId(): string {
  const projectId = process.env.REVENUECAT_PROJECT_ID;
  if (!projectId) throw new Error("REVENUECAT_PROJECT_ID is not configured.");
  return projectId;
}

async function revenueCat(path: string, options: {
  method?: string;
  body?: unknown;
  idempotencyKey?: string;
} = {}): Promise<JsonObject> {
  // The connected RevenueCat OAuth integration can configure products but
  // lacks customer-write/purchase-write scopes. A restricted server-side API
  // key is required for starter grants and completed-job deductions.
  const secret = process.env.REVENUECAT_SECRET_API_KEY;
  const headers = {
    ...(options.body === undefined ? {} : { "Content-Type": "application/json" }),
    ...(options.idempotencyKey ? { "Idempotency-Key": options.idempotencyKey } : {}),
  };
  const response = secret
    ? await fetch(`https://api.revenuecat.com/v2${path}`, {
        method: options.method ?? "GET",
        signal: AbortSignal.timeout(30_000),
        headers: { ...headers, Authorization: `Bearer ${secret}` },
        ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
      })
    : options.method && options.method !== "GET"
      ? (() => { throw new Error("REVENUECAT_SECRET_API_KEY is required for customer credit changes."); })()
      : await connectors.proxy("revenuecat", `/v2${path}`, { method: "GET", headers });
  const payload = await response.json().catch(() => ({})) as JsonObject;
  if (!response.ok) {
    const detail = typeof payload.message === "string"
      ? payload.message
      : typeof payload.error === "string" ? payload.error : `RevenueCat returned HTTP ${response.status}.`;
    throw new RevenueCatApiError(detail, response.status);
  }
  return payload;
}

async function ensureRevenueCatCustomer(userId: string): Promise<void> {
  const projectId = encodeURIComponent(requiredProjectId());
  try {
    await revenueCat(`/projects/${projectId}/customers`, {
      method: "POST",
      body: { id: userId },
      idempotencyKey: `customer:${userId}`,
    });
  } catch (error) {
    // This endpoint may report a conflict if RevenueCat has already seen the
    // app user ID through its SDK; it remains the same Clerk customer ID.
    if (!(error instanceof RevenueCatApiError) || error.status !== 409) throw error;
  }
}

export async function getRevenueCatMinutes(userId: string,
  configuration: Awaited<ReturnType<typeof billingConfiguration>> | undefined = undefined,
  client: Pick<typeof pool, "query"> = pool): Promise<number> {
  configuration ??= await billingConfiguration(client);
  // While the SQL ledger is still in minutes, converted provider wallets must
  // keep their economic display value. The immutable journal is authoritative
  // until both ledgers and the shared provider are reconciled and reopened.
  if (configuration.version === 1 && configuration.paused) {
    const frozen = await client.query(
      "SELECT before_amount FROM billing_unit_conversions WHERE user_id=$1 AND unit_version=2 AND status<>'restored'", [userId]);
    if (frozen.rows.length === 1) return Number(frozen.rows[0].before_amount);
    if (frozen.rows.length > 1) throw new Error("Ambiguous frozen wallet evidence.");
  }
  if (configuration.version === 2) await proveSecondsWallet(userId, configuration.cutoverAt, client);
  const projectId = encodeURIComponent(requiredProjectId());
  const customerId = encodeURIComponent(userId);
  let payload: JsonObject;
  try {
    payload = await revenueCat(
      `/projects/${projectId}/customers/${customerId}/virtual_currencies`,
    );
  } catch (error) {
    if (error instanceof RevenueCatApiError && error.status === 404) return 0;
    throw error;
  }
  const items = Array.isArray(payload.items)
    ? payload.items
    : Array.isArray(payload.balances) ? payload.balances : null;
  if (!items) throw new Error("RevenueCat returned an unreadable wallet.");
  const balance = items.find((item): item is JsonObject =>
    typeof item === "object" && item !== null &&
    (item.code === currencyCode || item.currency_code === currencyCode ||
      (typeof item.currency === "object" && item.currency !== null &&
        (item.currency as JsonObject).code === currencyCode)),
  );
  if (!balance) return 0;
  const amount = balance.balance ?? balance.amount;
  const result = Number(amount);
  if (!Number.isSafeInteger(result) || result < 0) {
    throw new Error(`RevenueCat returned an invalid "${currencyCode}" balance.`);
  }
  return result;
}

async function proveSecondsWallet(userId: string, cutoverAt: string | null, client: Pick<typeof pool, "query"> = pool) {
  const journal = await client.query(
    "SELECT 1 FROM billing_unit_conversions WHERE user_id=$1 AND unit_version=2 AND status='verified'", [userId]);
  if (journal.rows.length) return;
  let customer: JsonObject;
  try { customer = await revenueCat(`/projects/${encodeURIComponent(requiredProjectId())}/customers/${encodeURIComponent(userId)}`); }
  catch (error) {
    if (error instanceof RevenueCatApiError && error.status === 404) return; // No wallet exists yet.
    throw error;
  }
  // New provider customers can only contain seconds after the catalog cutover.
  // An old wallet without its durable verified marker always fails closed.
  if (!cutoverAt || typeof customer.first_seen_at !== "number" ||
      customer.first_seen_at < Date.parse(cutoverAt))
    throw Object.assign(new Error("This wallet's seconds conversion has not been verified."), {statusCode:503});
  await client.query(`INSERT INTO billing_unit_conversions
    (operation_key,user_id,unit_version,before_amount,expected_amount,status,verified_at)
    VALUES($1,$2,2,0,0,'verified',now()) ON CONFLICT(operation_key) DO NOTHING`,
    [`seconds-billing:v2:new:${userId}`,userId]);
}

export async function adjustRevenueCatMinutes(
  userId: string,
  amount: number,
  idempotencyKey: string,
): Promise<void> {
  await assertSecondsBilling();
  if (!Number.isSafeInteger(amount) || amount === 0) {
    throw new Error("A non-zero integer credit adjustment is required.");
  }
  const projectId = encodeURIComponent(requiredProjectId());
  const customerId = encodeURIComponent(userId);
  await ensureRevenueCatCustomer(userId);
  const configuration = await billingConfiguration();
  await proveSecondsWallet(userId, configuration.cutoverAt);
  await revenueCat(
    `/projects/${projectId}/customers/${customerId}/virtual_currencies/transactions`,
    {
      method: "POST",
      idempotencyKey,
      body: {
        adjustments: { [currencyCode]: amount },
        reference: idempotencyKey,
      },
    },
  );
}

export async function deleteRevenueCatCustomer(userId: string): Promise<void> {
  const projectId = encodeURIComponent(requiredProjectId());
  const customerId = encodeURIComponent(userId);
  try {
    await revenueCat(`/projects/${projectId}/customers/${customerId}`, {
      method: "DELETE",
      idempotencyKey: `account-deletion:${userId}`,
    });
  } catch (error) {
    if (error instanceof RevenueCatApiError && error.status === 404) return;
    throw error;
  }
}

export { currencyCode as revenueCatMinutesCurrencyCode };

/** Authoritative completed/refunded purchases only; failed/abandoned checkout is not reported here. */
export async function getRevenueCatPurchaseHistory(userId: string): Promise<HistorySource[]> {
  const project = encodeURIComponent(requiredProjectId());
  const prefix = `/projects/${project}/customers/${encodeURIComponent(userId)}/purchases`;
  let path: string | null = `${prefix}?limit=100${process.env.NODE_ENV === "production" ? "&environment=production" : ""}`;
  const products = new Map<string, string>();
  const result: HistorySource[] = [];
  for (let page = 0; path && page < 20; page++) {
    let payload: JsonObject;
    try { payload = await revenueCat(path); }
    catch (error) {
      if (page === 0 && error instanceof RevenueCatApiError && error.status === 404) return [];
      throw error;
    }
    if (!Array.isArray(payload.items)) throw new Error("Invalid purchase history response.");
    for (const raw of payload.items) {
      const item = raw as JsonObject;
      if (process.env.NODE_ENV === "production" && (item.environment !== "production" || item.store === "test_store")) continue;
      if (item.ownership !== "purchased") continue;
      if (typeof item.product_id !== "string") throw new Error("Invalid purchase product.");
      let storeId = products.get(item.product_id);
      if (!storeId) {
        // Catalog access and customer access may have different permissions.
        const productPath = `/projects/${project}/products/${encodeURIComponent(item.product_id)}`;
        let product: JsonObject;
        try { product = await revenueCat(productPath); }
        catch (error) {
          if (!(error instanceof RevenueCatApiError) || error.status !== 403) throw error;
          const response = await connectors.proxy("revenuecat", `/v2${productPath}`, { method: "GET" });
          if (!response.ok) throw new Error("Purchase product could not be verified.");
          product = await response.json() as JsonObject;
        }
        if (typeof product.store_identifier !== "string") throw new Error("Invalid purchase product.");
        storeId = product.store_identifier;
        products.set(item.product_id, storeId);
      }
      const entry = purchaseHistory(item, storeId);
      if (entry) result.push(entry);
    }
    if (payload.next_page === null || payload.next_page === undefined) path = null;
    else if (typeof payload.next_page === "string" && payload.next_page.startsWith(`/v2${prefix}?`)) path = payload.next_page.slice(3);
    else throw new Error("Invalid purchase history cursor.");
  }
  if (path) throw new Error("Purchase history exceeded its page limit.");
  return result;
}

const purchaseChecks = new Map<string, { expires: number; paid: boolean }>();
const pendingPurchaseChecks = new Map<string, Promise<boolean>>();

/** Verify real purchases, not a balance which may consist of free starter grants. */
export async function hasRevenueCatPurchase(userId: string, options: {forceRefresh?:boolean} = {}): Promise<boolean> {
  const production = process.env.NODE_ENV === "production";
  const key = `${production ? "production" : "preview"}:${userId}`;
  const cached = purchaseChecks.get(key);
  if (!options.forceRefresh && cached?.paid && cached.expires > Date.now()) return true;
  const pending = pendingPurchaseChecks.get(key);
  if (pending && !options.forceRefresh) return pending;
  const check = (async () => {
    const prefix = `/projects/${encodeURIComponent(requiredProjectId())}/customers/${encodeURIComponent(userId)}/purchases`;
    let path: string | null = `${prefix}?limit=100${production ? "&environment=production" : ""}`;
    let paid = false;
    for (let page = 0; path && page < 20; page++) {
      let payload: JsonObject;
      try {
        payload = await revenueCat(path);
      } catch (error) {
        if (page === 0 && error instanceof RevenueCatApiError && error.status === 404) {
          path = null; break;
        }
        throw error; // Never silently downgrade an unverifiable paying customer.
      }
      if (!Array.isArray(payload.items)) throw new Error("Purchase verification returned an invalid response.");
      paid = payload.items.some((item: JsonObject) => {
        const revenue = item?.revenue_in_usd as JsonObject | undefined;
        return item?.status === "owned" && item.ownership === "purchased" &&
          typeof revenue?.gross === "number" && revenue.gross > 0 &&
          (!production || (item.environment === "production" && item.store !== "test_store"));
      });
      if (paid) break;
      if (payload.next_page === null || payload.next_page === undefined) { path = null; break; }
      const next = payload.next_page;
      if (typeof next !== "string" || !next.startsWith(`/v2${prefix}?`)) {
        throw new Error("Purchase verification returned an invalid pagination cursor.");
      }
      path = next.slice(3);
    }
    if (!paid && path) throw new Error("Purchase verification exceeded its page limit.");
    if (purchaseChecks.size >= 5000) purchaseChecks.clear();
    // Never cache "no purchase": checkout can complete immediately afterwards.
    if (paid) purchaseChecks.set(key, { paid:true, expires: Date.now() + 30_000 });
    return paid;
  })();
  pendingPurchaseChecks.set(key, check);
  try { return await check; }
  finally { pendingPurchaseChecks.delete(key); }
}