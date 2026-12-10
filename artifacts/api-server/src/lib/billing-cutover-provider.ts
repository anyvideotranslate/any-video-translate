import { ReplitConnectors } from "@replit/connectors-sdk";
const connector = new ReplitConnectors();
const project = () => {
  if (!process.env.REVENUECAT_PROJECT_ID) throw new Error("Provider project is not configured.");
  return `/v2/projects/${encodeURIComponent(process.env.REVENUECAT_PROJECT_ID)}`;
};
type Json = Record<string, unknown>;
async function call(path: string, body?: Json, key?: string): Promise<Json> {
  const method = body ? "POST" : "GET";
  // Catalog management uses the connected integration; customer changes use
  // the existing restricted runtime key, not OAuth's insufficient write scope.
  const transaction = path.endsWith("/virtual_currencies/transactions");
  let response: Response;
  if (transaction) {
    const secret = process.env.REVENUECAT_SECRET_API_KEY;
    if (!secret || !key) throw new Error("Customer-write authorization is unavailable.");
    response = await fetch(`https://api.revenuecat.com${path}`, {
      method, signal: AbortSignal.timeout(30_000),
      headers: {Authorization:`Bearer ${secret}`,"Content-Type":"application/json","Idempotency-Key":key},
      body:JSON.stringify(body),
    });
  } else {
    response = await connector.proxy("revenuecat", path, {
      method, headers: body ? {"Content-Type":"application/json"} : {},
      ...(body ? {body:JSON.stringify(body)} : {}),
    });
  }
  if (!response.ok) throw Object.assign(
    new Error(`Provider ${transaction ? "wallet adjustment" : body ? "grant-policy update" : "read"} failed (HTTP ${response.status}). Keep billing paused.`),
    {definitelyRejected:[400,401,403,404,422,429].includes(response.status)});
  const result = await response.json() as unknown;
  if (!result || typeof result !== "object" || Array.isArray(result)) throw new Error("Unreadable provider response.");
  return result as Json;
}
export async function providerList(suffix: string): Promise<Json[]> {
  const result: Json[] = [];
  let path: string | null = `${project()}${suffix}${suffix.includes("?") ? "&" : "?"}limit=100`;
  const seen = new Set<string>();
  for (let page=0;path && page<100;page++) {
    if (seen.has(path)) throw new Error("Provider pagination repeated.");
    seen.add(path);
    const data = await call(path);
    if (!Array.isArray(data.items)) throw new Error("Unreadable provider list.");
    result.push(...data.items as Json[]);
    if (!data.next_page) path=null;
    else {
      const next = new URL(String(data.next_page),"https://api.revenuecat.com");
      if (next.origin !== "https://api.revenuecat.com" || !next.pathname.startsWith(project()+"/"))
        throw new Error("Unexpected provider pagination host/project.");
      path=next.pathname+next.search;
    }
  }
  if (path) throw new Error("Provider list is incomplete.");
  return result;
}
export async function providerSnapshot() {
  const currencies=await providerList("/virtual_currencies"),products=await providerList("/products");
  const customers: Json[]=[];
  for(const customer of await providerList("/customers")) {
    if (typeof customer.id !== "string") throw new Error("Invalid provider customer.");
    const base=`/customers/${encodeURIComponent(customer.id)}`;
    customers.push({id:customer.id,customer,
      balances:await providerList(`${base}/virtual_currencies`),
      purchases:await providerList(`${base}/purchases?environment=production`),
      sandboxPurchases:await providerList(`${base}/purchases?environment=sandbox`)});
  }
  return {complete:true,unit_version:1,captured_at:new Date().toISOString(),currencies,products,customers};
}
export async function rawWallet(userId:string) {
  const values=await providerList(`/customers/${encodeURIComponent(userId)}/virtual_currencies`);
  const matches=values.filter(v => v.currency_code==="minutes" || v.code==="minutes");
  if(matches.length>1)throw new Error("Duplicate currency wallet.");
  const balance=matches.length ? Number(matches[0].balance ?? matches[0].amount) : 0;
  if(!Number.isSafeInteger(balance)||balance<0)throw new Error("Invalid currency wallet.");
  return balance;
}
export async function cutoverAdjustment(userId:string,amount:number,key:string) {
  if(!Number.isSafeInteger(amount)||amount===0)throw new Error("Invalid currency adjustment.");
  await call(`${project()}/customers/${encodeURIComponent(userId)}/virtual_currencies/transactions`,
    {adjustments:{minutes:amount},reference:key},key);
}
export async function currencyGrants() {
  const currencies=await providerList("/virtual_currencies");
  const currency=currencies.find(c=>c.code==="minutes");
  if(!currency || currency.code!=="minutes" || !Array.isArray(currency.product_grants))
    throw new Error("Complete grant policy is unavailable.");
  return currency;
}
export function grantPolicyUpdateBody(grants:unknown[]):Json {
  const allowed=new Set(["object","product_ids","amount","trial_amount","expire_at_cycle_end"]);
  return {product_grants:grants.map(value=>{
    if(!value || typeof value!=="object" || Array.isArray(value))
      throw new Error("Invalid grant policy.");
    const grant=value as Json;
    if(Object.keys(grant).some(key=>!allowed.has(key)))
      throw new Error("Unsupported grant-policy field. Keep billing paused.");
    if(!Array.isArray(grant.product_ids) || !grant.product_ids.length ||
      grant.product_ids.some(id=>typeof id!=="string" || !id) ||
      !Number.isSafeInteger(grant.amount) || Number(grant.amount)<0 ||
      !Number.isSafeInteger(grant.trial_amount) || Number(grant.trial_amount)<0 ||
      typeof grant.expire_at_cycle_end!=="boolean")
      throw new Error("Invalid grant-policy amounts or expiry settings.");
    // GET returns a read-only "object" discriminator. POST accepts only these
    // four writable fields; retain every product, trial and expiry rule.
    return {product_ids:[...grant.product_ids],amount:grant.amount,
      trial_amount:grant.trial_amount,expire_at_cycle_end:grant.expire_at_cycle_end};
  })};
}
export async function setCurrencyGrants(code:string,grants:unknown[]) {
  // The documented SDK update operation uses POST, not PUT.
  if(code!=="minutes")throw new Error("Unexpected cutover currency.");
  await call(`${project()}/virtual_currencies/${encodeURIComponent(code)}`,grantPolicyUpdateBody(grants));
}
