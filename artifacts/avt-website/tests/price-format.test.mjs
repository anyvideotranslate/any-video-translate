import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { formatPackPrice, formatPerMinutePrice } from "../src/lib/price-format.ts";

test("pack prices use the requested symbols and fixed currency conventions", () => {
  assert.equal(formatPackPrice(1.99, "USD"), "$1.99");
  assert.equal(formatPackPrice(4.99, "EUR"), "€4.99");
  assert.equal(formatPackPrice(4.49, "GBP"), "£4.49");
  assert.equal(formatPackPrice(199, "INR"), "₹199");
  assert.equal(formatPackPrice(699, "INR"), "₹699");
  assert.equal(formatPackPrice(1699, "INR"), "₹1,699");
  assert.equal(formatPackPrice(4499, "INR"), "₹4,499");
  assert.equal(formatPackPrice(5, "USD"), "$5.00");
});
test("per-minute rates use two decimals, including fractional rupees", () => {
  assert.equal(formatPerMinutePrice(3.99, 15, "USD"), "$0.27");
  assert.equal(formatPerMinutePrice(9.99, 60, "USD"), "$0.17");
  assert.equal(formatPerMinutePrice(19.99, 150, "EUR"), "€0.13");
  assert.equal(formatPerMinutePrice(44.99, 400, "USD"), "$0.11");
  assert.equal(formatPerMinutePrice(38.99, 400, "GBP"), "£0.10");
  assert.equal(formatPerMinutePrice(199, 15, "INR"), "₹13.27");
  assert.equal(formatPerMinutePrice(699, 60, "INR"), "₹11.65");
  assert.equal(formatPerMinutePrice(1699, 150, "INR"), "₹11.33");
  assert.equal(formatPerMinutePrice(4499, 400, "INR"), "₹11.25");
});
test("browser/default language is never consulted for price formatting", () => {
  const NumberFormat = Intl.NumberFormat;
  const calls = [];
  const spy = mock.method(Intl, "NumberFormat", function(locale, options) {
    calls.push(locale);
    return new NumberFormat(locale ?? "sv-SE", options);
  });
  try {
    for (const currency of ["USD", "EUR", "GBP", "INR"]) {
      formatPackPrice(249, currency);
      formatPerMinutePrice(12.99, 200, currency);
    }
    assert.deepEqual(calls, ["en-US", "en-US", "en-US", "en-US", "en-US", "en-US", "en-IN", "en-IN"]);
  } finally { spy.mock.restore(); }
});
