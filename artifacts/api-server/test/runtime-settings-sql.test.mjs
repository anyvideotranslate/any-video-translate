import assert from "node:assert/strict";
import { test, after } from "node:test";
import { pool } from "@workspace/db";
import { initializeRuntimeSettings } from "../src/lib/runtime-settings.ts";

after(() => pool.end());

test("empty published settings are initialized atomically, repeatably, without overwriting administrator changes", async () => {
  const schema = process.env.PREPUBLISH_DB_SCHEMA;
  assert.match(schema ?? "", /^avt_prepublish_\d+_\d+$/);
  const current = await pool.query("SELECT current_schema() AS schema");
  assert.equal(current.rows[0].schema, schema, "Never modify the real billing schema");

  // Reproduce Publish's schema-only state, rather than testing seeded migrations.
  await pool.query("CREATE TABLE IF NOT EXISTS website_pricing_migrations (id text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())");
  await pool.query("DELETE FROM website_prices");
  await pool.query("DELETE FROM website_pricing_migrations");
  await pool.query("DELETE FROM translation_credit_settings");
  const snapshot = async () => {
    const result = await pool.query(`SELECT
      (SELECT count(*)::text FROM translation_credit_reservations) AS reservations,
      (SELECT count(*)::text FROM translation_starter_grants) AS starter_grants,
      (SELECT count(*)::text FROM translation_promo_grants) AS bonus_grants`);
    return result.rows[0];
  };
  const balancesBefore = await snapshot();
  assert.deepEqual(await initializeRuntimeSettings(), { welcomeSettingsCreated: 1, displayPricesCreated: 16 });
  assert.equal((await pool.query("SELECT welcome_minutes FROM translation_credit_settings WHERE id=1")).rows[0].welcome_minutes, 5);
  assert.equal((await pool.query("SELECT amount FROM website_prices WHERE currency='INR' AND minutes=400")).rows[0].amount,
               "4499.00");
  assert.deepEqual(await initializeRuntimeSettings(), { welcomeSettingsCreated: 0, displayPricesCreated: 0 });

  await pool.query("UPDATE translation_credit_settings SET welcome_minutes=0 WHERE id=1");
  await pool.query("UPDATE website_prices SET amount=7.77 WHERE currency='USD' AND minutes=15");
  await pool.query("DELETE FROM website_prices WHERE currency='EUR' AND minutes=60");
  assert.deepEqual(await initializeRuntimeSettings(), { welcomeSettingsCreated: 0, displayPricesCreated: 1 });
  assert.equal((await pool.query("SELECT welcome_minutes FROM translation_credit_settings WHERE id=1")).rows[0].welcome_minutes, 0);
  assert.equal((await pool.query("SELECT amount FROM website_prices WHERE currency='USD' AND minutes=15")).rows[0].amount, "7.77");
  assert.deepEqual(await snapshot(), balancesBefore);
});

test("legacy display packs migrate once, replacing the 60-minute price without changing welcome settings", async () => {
  const schema = (await pool.query("SELECT current_schema() AS schema")).rows[0].schema;
  assert.match(schema, /^avt_prepublish_\d+_\d+$/);
  await pool.query("DELETE FROM website_prices");
  await pool.query("DELETE FROM website_pricing_migrations");
  await pool.query("ALTER TABLE website_prices DROP CONSTRAINT website_prices_minutes_check");
  await pool.query("ALTER TABLE website_prices ADD CONSTRAINT website_prices_minutes_check CHECK (minutes IN (10,60,200,500))");
  for (const currency of ["USD", "EUR", "GBP", "INR"]) {
    for (const minutes of [10, 60, 200, 500]) {
      await pool.query("INSERT INTO website_prices (currency,minutes,amount) VALUES ($1,$2,$3)", [currency,minutes,4.99]);
    }
  }
  const welcomeBefore = (await pool.query("SELECT welcome_minutes FROM translation_credit_settings WHERE id=1")).rows[0].welcome_minutes;
  await initializeRuntimeSettings();
  const rows = (await pool.query("SELECT currency,minutes,amount FROM website_prices ORDER BY currency,minutes")).rows;
  assert.equal(rows.length, 16);
  assert.deepEqual([...new Set(rows.map(r => r.minutes))], [15, 60, 150, 400]);
  assert.equal(rows.find(r => r.currency === "USD" && r.minutes === 60).amount, "9.99");
  assert.equal(rows.find(r => r.currency === "GBP" && r.minutes === 400).amount, "38.99");
  assert.equal(rows.find(r => r.currency === "INR" && r.minutes === 15).amount,
               "199.00");
  assert.equal((await pool.query("SELECT welcome_minutes FROM translation_credit_settings WHERE id=1")).rows[0].welcome_minutes, welcomeBefore);
  assert.deepEqual(await initializeRuntimeSettings(), { welcomeSettingsCreated: 0, displayPricesCreated: 0 });
});

test("approved INR replacement reaches production once and preserves other currencies and minute grants", async () => {
  assert.match((await pool.query("SELECT current_schema() AS schema")).rows[0].schema,
               /^avt_prepublish_\d+_\d+$/);
  const oldEnv = process.env.NODE_ENV;
  try {
    await pool.query("DELETE FROM website_prices");
    await pool.query("DELETE FROM website_pricing_migrations");
    process.env.NODE_ENV = "production";
    await initializeRuntimeSettings();
    const original = (await pool.query("SELECT currency,minutes,amount FROM website_prices ORDER BY currency,minutes")).rows;
    assert.deepEqual(original.filter(r => r.currency === "INR").map(r => r.amount),
                     ["199.00", "699.00", "1699.00", "4499.00"]);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM website_pricing_migrations WHERE id=$1",
                                  ["approved-inr-prices-2026-10-12"])).rows[0].n, 1);
    process.env.NODE_ENV = "development";
    await initializeRuntimeSettings();
    const updated = (await pool.query("SELECT currency,minutes,amount FROM website_prices ORDER BY currency,minutes")).rows;
    assert.deepEqual(updated.filter(r => r.currency === "INR").map(r => r.amount),
                     ["199.00", "699.00", "1699.00", "4499.00"]);
    assert.deepEqual(updated.filter(r => r.currency !== "INR"), original.filter(r => r.currency !== "INR"));
    assert.deepEqual(updated.filter(r => r.currency === "INR").map(r => r.minutes), [15, 60, 150, 400]);
    await pool.query("UPDATE website_prices SET amount=200 WHERE currency='INR' AND minutes=15");
    await initializeRuntimeSettings();
    assert.equal((await pool.query("SELECT amount FROM website_prices WHERE currency='INR' AND minutes=15")).rows[0].amount, "200.00",
                 "A later admin edit must survive restarts");
  } finally {
    if (oldEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = oldEnv;
  }
});

test("existing production catalog gets only the approved INR replacement", async () => {
  const snapshot = async () => (await pool.query(`SELECT
    (SELECT count(*)::text FROM translation_credit_reservations) AS reservations,
    (SELECT count(*)::text FROM translation_starter_grants) AS starter_grants,
    (SELECT count(*)::text FROM translation_promo_grants) AS bonus_grants`)).rows[0];
  const oldEnv = process.env.NODE_ENV;
  try {
    process.env.NODE_ENV = "production";
    await initializeRuntimeSettings();
    await pool.query("DELETE FROM website_pricing_migrations WHERE id=$1", ["approved-inr-prices-2026-10-12"]);
    await pool.query("UPDATE website_prices SET amount=69 WHERE currency='INR' AND minutes=15");
    await pool.query("UPDATE website_prices SET amount=7.77 WHERE currency='USD' AND minutes=15");
    const other = (await pool.query("SELECT * FROM website_prices WHERE currency<>'INR' ORDER BY currency,minutes")).rows;
    const before = await snapshot();
    await initializeRuntimeSettings();
    assert.equal((await pool.query("SELECT amount FROM website_prices WHERE currency='INR' AND minutes=15")).rows[0].amount, "199.00");
    assert.deepEqual((await pool.query("SELECT * FROM website_prices WHERE currency<>'INR' ORDER BY currency,minutes")).rows, other);
    assert.deepEqual(await snapshot(), before);
  } finally {
    if (oldEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = oldEnv;
  }
});

test("an initialization failure rolls back both setting writes and releases the connection", async () => {
  const calls = [];
  const failure = new Error("Synthetic price write failure");
  const database = { async connect() { return {
    async query(sql) {
      calls.push(sql);
      if (sql.startsWith("INSERT INTO website_prices")) throw failure;
      return { rowCount: 1 };
    },
    release() { calls.push("RELEASE"); },
  }; } };
  await assert.rejects(initializeRuntimeSettings(database), error => error === failure);
  assert.equal(calls[0], "BEGIN");
  assert.deepEqual(calls.slice(-2), ["ROLLBACK", "RELEASE"]);
  assert.equal(calls.includes("COMMIT"), false);
});
