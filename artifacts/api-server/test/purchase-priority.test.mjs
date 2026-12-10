import assert from "node:assert/strict";
import { mock, test, beforeEach, afterEach } from "node:test";

// No live purchases, customers, keys, or billing operations.
process.env.REVENUECAT_PROJECT_ID = "proj-test";
process.env.REVENUECAT_SECRET_API_KEY = "test-key";
process.env.NODE_ENV = "production";
const { hasRevenueCatPurchase } = await import("../src/lib/revenuecat-credits.ts");
const purchase = { status: "owned", ownership: "purchased", environment: "production",
  store: "play_store", revenue_in_usd: { gross: 9.99 } };
let replies, calls;
beforeEach(() => {
  replies = []; calls = [];
  mock.method(globalThis, "fetch", async (url, options) => {
    calls.push({ url, options });
    const reply = replies.shift();
    assert.ok(reply, "Unexpected remote request");
    return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200 });
  });
});
afterEach(() => mock.restoreAll());

test("verified purchase gets priority; repeat checks use a short-lived cache", async () => {
  replies.push({ body: { items: [purchase], next_page: null } });
  assert.equal(await hasRevenueCatPurchase("buyer"), true);
  assert.equal(await hasRevenueCatPurchase("buyer"), true);
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /environment=production/);
  assert.equal(calls[0].options.headers.Authorization, "Bearer test-key");
});

test("a purchase immediately after a free check is reverified without a five-second wait",async()=>{
  replies.push({body:{items:[],next_page:null}},{body:{items:[purchase],next_page:null}});
  assert.equal(await hasRevenueCatPurchase("instant-buyer"),false);
  assert.equal(await hasRevenueCatPurchase("instant-buyer",{forceRefresh:true}),true);
  assert.equal(calls.length,2);
});

test("negative purchase checks are never cached",async()=>{
  replies.push({body:{items:[],next_page:null}},{body:{items:[purchase],next_page:null}});
  assert.equal(await hasRevenueCatPurchase("no-negative-cache"),false);
  assert.equal(await hasRevenueCatPurchase("no-negative-cache"),true);
  assert.equal(calls.length,2);
});

test("free grants, refunded purchases, sandbox and family sharing do not prove payment", async () => {
  const cases = [
    [], [{ ...purchase, status: "refunded" }],
    [{ ...purchase, environment: "sandbox" }],
    [{ ...purchase, store: "test_store" }],
    [{ ...purchase, ownership: "family_shared" }],
    [{ ...purchase, revenue_in_usd: { gross: 0 } }],
    [{ ...purchase, revenue_in_usd: { gross: "9.99" } }],
  ];
  for (let i = 0; i < cases.length; i++) {
    replies.push({ body: { items: cases[i], next_page: null } });
    assert.equal(await hasRevenueCatPurchase(`free-${i}`), false);
  }
});

test("preview permits verified sandbox purchases, without carrying them into production", async () => {
  process.env.NODE_ENV = "development";
  try {
    replies.push({ body: { items: [{ ...purchase, environment: "sandbox", store: "test_store" }] } });
    assert.equal(await hasRevenueCatPurchase("preview-buyer"), true);
  } finally { process.env.NODE_ENV = "production"; }
  replies.push({ body: { items: [] } });
  assert.equal(await hasRevenueCatPurchase("preview-buyer"), false);
});

test("a new account without a RevenueCat customer is free, not a service failure", async () => {
  replies.push({ status: 404, body: {} });
  assert.equal(await hasRevenueCatPurchase("new-account"), false);
});

test("later purchase pages are checked and requests are deduplicated", async () => {
  replies.push(
    { body: { items: [], next_page: "/v2/projects/proj-test/customers/paged/purchases?starting_after=old" } },
    { body: { items: [purchase] } },
  );
  assert.deepEqual(await Promise.all([hasRevenueCatPurchase("paged"), hasRevenueCatPurchase("paged")]), [true, true]);
  assert.equal(calls.length, 2);
});

test("unavailable verification fails explicitly rather than silently treating paid users as free", async () => {
  replies.push({ status: 403, body: { message: "Purchase read permission missing" } });
  await assert.rejects(hasRevenueCatPurchase("unverifiable"), /permission missing/);
  replies.push({ body: { items: [purchase] } });
  assert.equal(await hasRevenueCatPurchase("unverifiable"), true);
});

test("malformed purchase lists and unsafe pagination cursors fail closed", async () => {
  replies.push({ body: { items: null } });
  await assert.rejects(hasRevenueCatPurchase("bad-list"), /invalid response/);
  replies.push({ body: { items: [], next_page: "https://untrusted.example/purchases" } });
  await assert.rejects(hasRevenueCatPurchase("bad-cursor"), /invalid pagination/);
});
