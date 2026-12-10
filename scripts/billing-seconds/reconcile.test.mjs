import { test } from "node:test";
import assert from "node:assert/strict";
import { simulateConversion, reconcile } from "./reconcile.mjs";

function fixture() {
  return {
    db: { unit_version: 1, captured_at: "2026-10-14T00:00:00Z",
      translation_credit_reservations: [{ user_id: "account", minutes: 2, promo_minutes: 1,
        partial_original_minutes: null, refunded_paid_minutes: 0, billing_exempt: false, status: "reserved" }],
      translation_starter_grants: [{ user_id: "guest", granted_minutes: 5, guest_remaining_minutes: 4 }],
      translation_promo_grants: [{ user_id: "account", minutes: 30, remaining_minutes: 20, expires_at: "2099-01-01" }],
      translation_promo_allocations: [{ minutes: 1 }],
      translation_credit_settings: [{ welcome_minutes: 5 }],
      african_minute_grants: [{ minutes: 30 }],
      translation_web_history: [{ state: { minutes: 2, consumed_minutes: 1, released_minutes: 1, duration_sec: 12.3 } }],
    },
    provider: { complete: true, unit_version: 1, captured_at: "2026-10-14T00:00:01Z",
      customers: [{ id: "account", purchases: [], sandboxPurchases: [],
        balances: [{ currency_code: "minutes", balance: 15 }, { currency_code: "unrelated", balance: 9 }] }],
    },
  };
}

test("all monetary fields convert exactly, including 300-second signup and 1,800-second tester grants", () => {
  const { db, provider } = fixture();
  const before = structuredClone({ db, provider });
  const after = simulateConversion(db, provider);
  assert.deepEqual({ db, provider }, before, "Original snapshot must remain untouched");
  assert.equal(after.provider.customers[0].balances[0].balance, 900);
  assert.equal(after.provider.customers[0].balances[1].balance, 9);
  assert.equal(after.db.translation_starter_grants[0].granted_minutes, 300);
  assert.equal(after.db.translation_starter_grants[0].guest_remaining_minutes, 240);
  assert.equal(after.db.translation_promo_grants[0].minutes, 1800);
  assert.equal(after.db.translation_promo_grants[0].remaining_minutes, 1200);
  assert.equal(after.db.translation_credit_reservations[0].minutes, 120);
  assert.equal(after.db.translation_credit_reservations[0].promo_minutes, 60);
  assert.equal(after.db.translation_web_history[0].state.consumed_minutes, 60);
  assert.equal(after.db.translation_web_history[0].state.duration_sec, 12.3);
  const report = reconcile(db, provider);
  assert.equal(report.total_balance_before_minutes, 39);
  assert.equal(report.total_balance_after_seconds, 2340);
  assert.ok(report.categories.every(r => r.difference_seconds === 0));
});
test("running versioned conversion twice is a no-op", () => {
  const { db, provider } = fixture(), first = simulateConversion(db, provider);
  assert.deepEqual(simulateConversion(first.db, first.provider), first);
});
test("mixed and unknown versions are rejected", () => {
  const { db, provider } = fixture();
  assert.throws(() => simulateConversion(db, { ...provider, unit_version: 2 }), /Mixed-unit/);
  assert.throws(() => simulateConversion({ ...db, unit_version: 3 }, { ...provider, unit_version: 3 }), /Unknown unit/);
});
test("incomplete provider snapshots are rejected", () => {
  const { db, provider } = fixture();
  assert.throws(() => simulateConversion(db, { ...provider, complete: false }), /incomplete/);
});
test("negative, fractional and overflowing balances are rejected", () => {
  for (const amount of [-1, 1.5, Number.MAX_SAFE_INTEGER]) {
    const { db, provider } = fixture();
    provider.customers[0].balances[0].balance = amount;
    assert.throws(() => simulateConversion(db, provider), /safe integers/);
  }
});
test("missing ledger tables and fields fail explicitly", () => {
  const { db, provider } = fixture();
  delete db.translation_credit_settings;
  assert.throws(() => simulateConversion(db, provider), /Missing billing table/);
  const other = fixture();
  delete other.db.translation_starter_grants[0].granted_minutes;
  assert.throws(() => simulateConversion(other.db, other.provider), /Missing monetary field/);
});
test("admin exemption, filenames, history times and other metadata are preserved", () => {
  const { db, provider } = fixture();
  db.translation_credit_reservations[0].billing_exempt = true;
  db.translation_web_history[0].state.filename = "voice-note.mp4";
  const after = simulateConversion(db, provider);
  assert.equal(after.db.translation_credit_reservations[0].billing_exempt, true);
  assert.equal(after.db.translation_web_history[0].state.filename, "voice-note.mp4");
  assert.equal(after.db.translation_web_history[0].state.duration_sec, 12.3);
  assert.equal(reconcile(db, provider).categories.find(r => r.category.startsWith("Open")).records, 0);
});
