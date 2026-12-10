import assert from "node:assert/strict";
export function grantPolicyIdentity(grants) {
  assert.ok(Array.isArray(grants), "Complete grant policy required.");
  const allowed = new Set(["object","product_ids","amount","trial_amount","expire_at_cycle_end"]);
  const seen = new Set();
  const policies = grants.flatMap(grant => {
    assert.ok(grant && typeof grant === "object" && !Array.isArray(grant), "Invalid grant policy.");
    assert.ok(Object.keys(grant).every(key => allowed.has(key)), "Unsupported grant-policy field.");
    assert.ok(Array.isArray(grant.product_ids) && grant.product_ids.length, "Missing grant products.");
    assert.ok(Number.isSafeInteger(grant.amount) && grant.amount >= 0, "Invalid grant amount.");
    assert.ok(Number.isSafeInteger(grant.trial_amount) && grant.trial_amount >= 0, "Invalid trial amount.");
    assert.equal(typeof grant.expire_at_cycle_end, "boolean", "Invalid expiry policy.");
    return grant.product_ids.map(id => {
      assert.ok(typeof id === "string" && id.length && !seen.has(id), "Invalid or duplicate grant product.");
      seen.add(id);
      return [id,grant.amount,grant.trial_amount,grant.expire_at_cycle_end];
    });
  });
  // RevenueCat may reorder IDs, reorder rows or coalesce equivalent grants.
  // Compare the complete per-product policy, never its grouping or metadata.
  return JSON.stringify(policies.sort((a,b) => a[0].localeCompare(b[0])));
}
export function providerSecondsPlan(snapshot) {
  assert.equal(snapshot.complete, true);
  assert.equal(snapshot.unit_version, 1);
  const currency = snapshot.currencies.find(c => c.code === "minutes");
  assert.ok(currency && Array.isArray(currency.product_grants), "Complete currency grant policy required.");
  const product_grants = currency.product_grants.map(grant => {
    assert.ok(Number.isSafeInteger(grant.amount) && grant.amount >= 0);
    assert.ok(Number.isSafeInteger(grant.trial_amount) && grant.trial_amount >= 0);
    return { ...grant, amount: grant.amount * 60, trial_amount: grant.trial_amount * 60,
      product_ids: [...grant.product_ids] };
  });
  const grantsByProduct = new Map(product_grants.flatMap(g => g.product_ids.map(id => [id,g.amount])));
  const expected = { avt_minutes_15:900,avt_minutes_60b:3600,avt_minutes_150:9000,avt_minutes_400:24000 };
  for (const [storeId,seconds] of Object.entries(expected)) {
    const products = snapshot.products.filter(p => p.store_identifier === storeId);
    assert.ok(products.length, `Missing pack ${storeId}`);
    for (const product of products) assert.equal(grantsByProduct.get(product.id), seconds, storeId);
  }
  return { version:2, offline_only:true, currency_code:currency.code,
    // Update replaces the complete list: preserve every legacy product, expiry
    // rule and trial. No new purchase webhook or second server grant is added.
    before_product_grants:currency.product_grants, product_grants,
    wallets:snapshot.customers.map(customer => {
      const matches = customer.balances.filter(b => b.currency_code === currency.code);
      assert.ok(matches.length <= 1);
      const before = matches.length ? Number(matches[0].balance) : 0;
      assert.ok(Number.isSafeInteger(before) && before >= 0 && Number.isSafeInteger(before*60));
      return {customer_id:customer.id,before,expected_after:before*60,adjustment:before*59,
        operation_key:`seconds-billing:v2:wallet:${customer.id}`};
    }) };
}
