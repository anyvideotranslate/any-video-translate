import assert from "node:assert/strict";
import { test } from "node:test";
import { productIds, minutesForProduct, packageProductId, storePerMinute } from "../lib/minutePacks.ts";

test("only the four new products are visible, including the separate new 60-minute SKU", () => {
  assert.deepEqual([...productIds], ["avt_minutes_15", "avt_minutes_60b", "avt_minutes_150", "avt_minutes_400"]);
  assert.deepEqual(productIds.map(id => minutesForProduct[id]), [15, 60, 150, 400]);
  for (const id of ["avt_minutes_10", "avt_minutes_60", "avt_minutes_200", "avt_minutes_500"]) {
    assert.equal(packageProductId({identifier:"avt_minutes_60b",product:{identifier:id}}), null);
  }
  assert.equal(packageProductId({product:{identifier:"avt_minutes_60b:buy"}}), "avt_minutes_60b");
});
test("per-minute rates come from the actual store currency and price, not website/IP estimates", () => {
  assert.equal(storePerMinute(3.99, "USD", 15), "$0.27");
  assert.equal(storePerMinute(8.49, "GBP", 60), "£0.14");
  assert.equal(storePerMinute(199, "INR", 15), "₹13.27");
  assert.equal(storePerMinute(699, "INR", 60), "₹11.65");
  assert.equal(storePerMinute(1699, "INR", 150), "₹11.33");
  assert.equal(storePerMinute(4499, "INR", 400), "₹11.25");
  assert.throws(() => storePerMinute(NaN, "USD", 15));
  assert.throws(() => storePerMinute(9.99, "", 60));
});
