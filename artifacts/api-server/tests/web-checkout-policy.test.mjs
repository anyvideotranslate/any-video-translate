import assert from "node:assert/strict";
import { after, mock, test } from "node:test";
import { pool } from "@workspace/db";
import { checkoutCountry, getVerifiedWebCheckoutQuote } from "../src/lib/web-checkout-policy.ts";
after(() => pool.end());

test("Indian display IP or billing address never qualifies a foreign card for INR", () => {
  for (const cardCountry of ["US", "GB", "DE"]) {
    assert.equal(checkoutCountry({ method: "card", cardCountry, billingCountry: "IN" }), cardCountry);
  }
  assert.throws(() => checkoutCountry({ method: "card", cardCountry: null, billingCountry: "IN" }));
});

test("international billing country selects regional pricing; verified Indian cards/methods may use INR", () => {
  assert.equal(checkoutCountry({ method: "card", cardCountry: "US", billingCountry: "DE" }), "DE");
  assert.equal(checkoutCountry({ method: "card", cardCountry: "IN", billingCountry: "GB" }), "IN");
  assert.equal(checkoutCountry({ method: "upi", paymentCountry: "IN" }), "IN");
  assert.equal(checkoutCountry({ method: "netbanking", paymentCountry: "IN" }), "IN");
  assert.throws(() => checkoutCountry({ method: "upi", paymentCountry: "US" }));
});

test("quotes use server prices and exact minor amounts, reject legacy packs and unknown payment origin", async () => {
  const amounts = { USD: [3.99,9.99,19.99,44.99], EUR: [3.99,9.99,19.99,44.99],
                    GBP: [3.49,8.49,16.99,38.99], INR: [199,699,1699,4499] };
  const rows = Object.entries(amounts).flatMap(([currency,prices]) =>
    [15,60,150,400].map((minutes,i) => ({currency,minutes,amount:String(prices[i])})));
  const query = mock.method(pool, "query", async () => ({ rows }));
  try {
    const foreign = await getVerifiedWebCheckoutQuote(60, { method:"card",cardCountry:"GB",billingCountry:"IN" });
    assert.equal(foreign.currency, "GBP");
    assert.equal(foreign.amountMinor, 849);
    const india = await getVerifiedWebCheckoutQuote(400, {method:"upi",paymentCountry:"IN"});
    assert.equal(india.currency,"INR");
    assert.equal(india.amountMinor,449900);
    await assert.rejects(getVerifiedWebCheckoutQuote(10, {method:"card",cardCountry:"US",billingCountry:"US"}));
    await assert.rejects(getVerifiedWebCheckoutQuote(15, {method:"card",cardCountry:null,billingCountry:"IN"}));
  } finally { query.mock.restore(); }
});
