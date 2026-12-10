import assert from "node:assert/strict";

export const MIGRATION_VERSION = 2;
const CURRENCY = "minutes";
const HOLD_STATUSES = new Set(["reserved", "settling", "settlement_uncertain",
  "settlement_applied", "cancel_requested", "refund_pending"]);
const DB_FIELDS = {
  translation_credit_reservations: ["minutes", "promo_minutes", "partial_original_minutes", "refunded_paid_minutes"],
  translation_starter_grants: ["granted_minutes", "guest_remaining_minutes"],
  translation_promo_grants: ["minutes", "remaining_minutes"],
  translation_promo_allocations: ["minutes"],
  translation_credit_settings: ["welcome_minutes"],
  african_minute_grants: ["minutes"],
};
const HISTORY_FIELDS = ["minutes", "consumed_minutes", "released_minutes"];

function integer(n) {
  assert.ok(Number.isSafeInteger(n) && n >= 0, "Amounts must be non-negative safe integers.");
  return n;
}
function scale(n) {
  return integer(integer(n) * 60);
}
function balance(c) {
  const matches = c.balances.filter(b => (b.currency_code ?? b.code ?? b.currency?.code) === CURRENCY);
  assert.ok(matches.length <= 1, "Duplicate wallet currency.");
  return matches.length ? integer(Number(matches[0].balance ?? matches[0].amount)) : 0;
}

/** Offline conversion ONLY. This function has no database/provider write access. */
export function simulateConversion(db, provider) {
  assert.equal(db.unit_version, provider.unit_version, "Mixed-unit snapshots are unsafe.");
  if (db.unit_version === MIGRATION_VERSION) return { db, provider };
  assert.equal(db.unit_version, 1, "Unknown unit version.");
  assert.equal(provider.complete, true, "An incomplete provider snapshot cannot be reconciled.");
  const nextDb = structuredClone(db), nextProvider = structuredClone(provider);
  for (const [table, fields] of Object.entries(DB_FIELDS)) {
    assert.ok(Array.isArray(nextDb[table]), `Missing billing table: ${table}`);
    for (const row of nextDb[table]) {
      for (const field of fields) {
        assert.ok(Object.hasOwn(row, field), `Missing monetary field: ${table}.${field}`);
        if (row[field] !== null) row[field] = scale(row[field]);
      }
    }
  }
  for (const row of nextDb.translation_web_history) {
    assert.ok([1,2].includes(row.state?.unit_version ?? 1), "Unknown stored-job units.");
    if (row.state?.unit_version === 2) continue;
    for (const field of HISTORY_FIELDS) {
      if (row.state?.[field] !== undefined && row.state[field] !== null) row.state[field] = scale(row.state[field]);
    }
    if (row.state) row.state.unit_version = 2;
  }
  for (const customer of nextProvider.customers) {
    for (const wallet of customer.balances) {
      if ((wallet.currency_code ?? wallet.code ?? wallet.currency?.code) !== CURRENCY) continue;
      if (Object.hasOwn(wallet, "balance")) wallet.balance = scale(Number(wallet.balance));
      else wallet.amount = scale(Number(wallet.amount));
    }
  }
  // Provider product grant configuration is NOT changed by this wallet dry run.
  for (const row of nextDb.translation_credit_settings) {
    row.unit_version = MIGRATION_VERSION;
    row.financial_state = "paused";
  }
  nextDb.unit_version = nextProvider.unit_version = MIGRATION_VERSION;
  return { db: nextDb, provider: nextProvider };
}

export function reconcile(db, provider) {
  const after = simulateConversion(db, provider);
  const secondRun = simulateConversion(after.db, after.provider);
  assert.deepEqual(secondRun, after, "Running conversion twice must be a no-op.");
  const ownerIds = new Set(db.translation_credit_reservations.filter(r => r.billing_exempt).map(r => r.user_id));
  const rows = [];
  const add = (category, originals, converted) => {
    assert.equal(originals.length, converted.length);
    const before = originals.reduce((n, x) => n + integer(x), 0);
    const seconds = converted.reduce((n, x) => n + integer(x), 0);
    const record = { category, records: originals.length, before_minutes: before,
      expected_seconds: scale(before), proposed_seconds: seconds, difference_seconds: seconds - scale(before) };
    assert.equal(record.difference_seconds, 0, `Reconciliation failed: ${category}`);
    originals.forEach((n, i) => assert.equal(converted[i], scale(n), `Per-record mismatch: ${category}`));
    rows.push(record);
  };
  const paid = c => !ownerIds.has(c.id) && c.purchases.length > 0;
  const free = c => !ownerIds.has(c.id) && !c.purchases.length;
  const exempt = c => ownerIds.has(c.id);
  for (const [name, filter] of [["Paid-account wallets", paid],
    ["Free/other wallets (no production purchases)", free], ["Wallets with historical exempt jobs (not current admin classification)", exempt]]) {
    add(name, provider.customers.filter(filter).map(balance), after.provider.customers.filter(filter).map(balance));
  }
  const promo = d => d.translation_promo_grants.filter(g => new Date(g.expires_at) > new Date(db.captured_at));
  add("Active promo remaining", promo(db).map(g => g.remaining_minutes), promo(after.db).map(g => g.remaining_minutes));
  const guests = d => d.translation_starter_grants.filter(g => g.guest_remaining_minutes !== null);
  add("Guest-trial remaining", guests(db).map(g => g.guest_remaining_minutes), guests(after.db).map(g => g.guest_remaining_minutes));
  const holds = d => d.translation_credit_reservations.filter(r => HOLD_STATUSES.has(r.status) && !r.billing_exempt);
  add("Open reservations (not additional balances)", holds(db).map(r => r.minutes), holds(after.db).map(r => r.minutes));

  const ledgerChecks = [];
  for (const [table, fields] of Object.entries(DB_FIELDS)) {
    for (const field of fields) {
      const before = db[table].filter(r => r[field] !== null).map(r => r[field]);
      const next = after.db[table].filter(r => r[field] !== null).map(r => r[field]);
      before.forEach((n, i) => assert.equal(next[i], scale(n), `${table}.${field} record mismatch`));
      ledgerChecks.push({ table, field, records: before.length,
        before_minutes: before.reduce((n, v) => n + integer(v), 0),
        after_seconds: next.reduce((n, v) => n + integer(v), 0), difference_seconds: 0 });
    }
  }
  for (const field of HISTORY_FIELDS) {
    const indices = db.translation_web_history.flatMap((r,i) =>
      r.state?.[field] != null && (r.state.unit_version ?? 1) === 1 ? [i] : []);
    const original = indices.map(i => db.translation_web_history[i]);
    const next = indices.map(i => after.db.translation_web_history[i]);
    original.forEach((r, i) => assert.equal(next[i].state[field], scale(r.state[field])));
    ledgerChecks.push({ table: "translation_web_history.state", field, records: original.length,
      before_minutes: original.reduce((n, r) => n + integer(r.state[field]), 0),
      after_seconds: next.reduce((n, r) => n + integer(r.state[field]), 0), difference_seconds: 0 });
  }
  const walletBefore = provider.customers.reduce((n, c) => n + balance(c), 0);
  const guestBefore = guests(db).reduce((n, g) => n + g.guest_remaining_minutes, 0);
  const promoBefore = promo(db).reduce((n, g) => n + g.remaining_minutes, 0);
  return { unit_version_before: 1, unit_version_after: MIGRATION_VERSION, offline_only: true,
    database_snapshot_at: db.captured_at, provider_snapshot_at: provider.captured_at,
    categories: rows, ledger_fields: ledgerChecks, rerun_noop: true,
    total_balance_before_minutes: walletBefore + guestBefore + promoBefore,
    total_balance_after_seconds: scale(walletBefore + guestBefore + promoBefore), total_difference_seconds: 0,
    production_purchase_records: provider.customers.reduce((n, c) => n + c.purchases.length, 0),
    sandbox_purchase_records: provider.customers.reduce((n, c) => n + (c.sandboxPurchases?.length ?? 0), 0) };
}
