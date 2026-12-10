import { test, mock, after } from "node:test";
import assert from "node:assert/strict";
import { pool } from "@workspace/db";
import {
  countryFromRequest, currencyForCountry, normalizeCountry, pricingFromRows,
  getWebsitePricing, PRICE_MESSAGE,
} from "../src/lib/website-pricing.ts";

const expected = {
  USD: [3.99, 9.99, 19.99, 44.99],
  EUR: [3.99, 9.99, 19.99, 44.99],
  GBP: [3.49, 8.49, 16.99, 38.99],
  INR: [199, 699, 1699, 4499],
};
const rows = Object.entries(expected).flatMap(([currency, amounts]) =>
  [15, 60, 150, 400].map((minutes, i) => ({ currency, minutes, amount: String(amounts[i]) })),
);
const request = (headers = {}, ip = "127.0.0.1") => ({
  header: name => headers[name], socket: { remoteAddress: ip },
});
after(() => pool.end());

test("all 16 prices are exact major-unit amounts, independent of FX and Google Play", () => {
  for (const currency of Object.keys(expected)) {
    const data = pricingFromRows(rows, { USD: "US", EUR: "FR", GBP: "GB", INR: "IN" }[currency]);
    assert.deepEqual(data.packs.map(p => p.amount), expected[currency]);
    assert.deepEqual(data.packs.map(p => p.minutes), [15, 60, 150, 400]);
    assert.equal(data.currency, currency);
    assert.equal(data.message, PRICE_MESSAGE);
    assert.equal(data.source, "website_price_table");
    assert.equal("currencies" in data, false);
  }
});
test("country mapping selects local currency and falls back to USD", () => {
  for (const [country, currency] of [
    ["IN", "INR"], ["GB", "GBP"], ["JE", "USD"], ["FR", "EUR"],
    ["DE", "EUR"], ["BG", "EUR"], ["US", "USD"], ["SE", "USD"],
    ["ME", "USD"], ["XK", "USD"], ["MC", "USD"],
    ["JP", "USD"], [null, "USD"],
  ]) assert.equal(currencyForCountry(country), currency);
  assert.equal(normalizeCountry(" in "), "IN");
  for (const c of ["XX", "ZZ", "USA", "", 5]) assert.equal(normalizeCountry(c), null);
});
test("hosting metadata and local IP lookup identify country without external calls", () => {
  assert.equal(countryFromRequest(request({ "cf-ipcountry": "IN" })), "IN");
  assert.equal(countryFromRequest(request({ "x-vercel-ip-country": "GB" })), "GB");
  const geo = Buffer.from(JSON.stringify({ country: { code: "FR" } })).toString("base64");
  assert.equal(countryFromRequest(request({ "x-nf-geo": geo })), "FR");
  assert.equal(countryFromRequest(request({ "x-nf-geo": "malformed" })), null);
  assert.equal(countryFromRequest(request({ "x-forwarded-for": "8.8.8.8, 127.0.0.1" })), "US");
  assert.equal(countryFromRequest(request({}, "::ffff:8.8.8.8")), "US");
  assert.equal(countryFromRequest(request({ "x-forwarded-for": "not-an-IP" })), null);
});
test("missing/invalid rows never silently produce sample or stale prices", () => {
  assert.throws(() => pricingFromRows(rows.slice(1), null));
  assert.throws(() => pricingFromRows([...rows.slice(1), rows[1]], null));
  for (const amount of ["NaN", "-1", "0"]) {
    assert.throws(() => pricingFromRows([{ ...rows[0], amount }, ...rows.slice(1)], null));
  }
});
test("database edits reload after 30 seconds without a rebuild and concurrent reads coalesce", async () => {
  let now = 1_000_000;
  let editedRows = rows;
  let calls = 0;
  const clock = mock.method(Date, "now", () => now);
  const query = mock.method(pool, "query", async () => { calls++; return { rows: editedRows }; });
  try {
    const initial = await Promise.all([getWebsitePricing("IN"), getWebsitePricing("GB")]);
    assert.equal(calls, 1);
    assert.equal(initial[0].packs[0].amount, 199);
    assert.equal(initial[1].packs[0].amount, 3.49);
    editedRows = rows.map(r => r.currency === "USD" && r.minutes === 15 ? { ...r, amount: "2.49" } : r);
    now += 30_001;
    assert.equal((await getWebsitePricing(null)).packs[0].amount, 2.49);
    assert.equal(calls, 2);
    editedRows = [];
    now += 30_001;
    await assert.rejects(() => getWebsitePricing(null));
  } finally {
    query.mock.restore();
    clock.mock.restore();
  }
});
