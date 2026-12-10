import { pool } from "@workspace/db";

// Approved initial display prices, not checkout charges or customer credits.
// Publish synchronizes table definitions, but does not copy these seed rows.
const initialPrices = [
  ["USD", 15, "3.99"], ["USD", 60, "9.99"], ["USD", 150, "19.99"], ["USD", 400, "44.99"],
  ["EUR", 15, "3.99"], ["EUR", 60, "9.99"], ["EUR", 150, "19.99"], ["EUR", 400, "44.99"],
  ["GBP", 15, "3.49"], ["GBP", 60, "8.49"], ["GBP", 150, "16.99"], ["GBP", 400, "38.99"],
  ["INR", 15, "69.00"], ["INR", 60, "249.00"], ["INR", 150, "549.00"], ["INR", 400, "1299.00"],
] as const;

// Approved INR replacement, applied once per environment on startup.
export const approvedIndianPrices = [
  ["INR", 15, "199.00"], ["INR", 60, "699.00"],
  ["INR", 150, "1699.00"], ["INR", 400, "4499.00"],
] as const;

export async function initializeRuntimeSettings(database: Pick<typeof pool, "connect"> = pool) {
  const client = await database.connect();
  try {
    await client.query("BEGIN");
    // Apply this approved price replacement once in each environment, including
    // published databases. Later restarts must preserve administrator edits.
    await client.query("SELECT pg_advisory_xact_lock(hashtext('avt-website-price-catalog'))");
    await client.query(`CREATE TABLE IF NOT EXISTS website_pricing_migrations (
      id text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now()
    )`);
    const migration = await client.query(
      "INSERT INTO website_pricing_migrations (id) VALUES ($1) ON CONFLICT DO NOTHING RETURNING id",
      ["minute-pack-prices-2026-10-07"],
    );
    const replacePrices = (migration.rowCount ?? 0) > 0;
    if (replacePrices) {
      await client.query("ALTER TABLE website_prices DROP CONSTRAINT IF EXISTS website_prices_minutes_check");
    }
    const welcome = await client.query(
      "INSERT INTO translation_credit_settings (id, welcome_minutes) VALUES (1, 5) ON CONFLICT (id) DO NOTHING",
    );
    const values = initialPrices.flatMap(([currency, minutes, amount]) => [currency, minutes, amount]);
    const placeholders = initialPrices.map((_, i) =>
      `($${i * 3 + 1}, $${i * 3 + 2}, $${i * 3 + 3})`).join(", ");
    const prices = await client.query(
      `INSERT INTO website_prices (currency, minutes, amount) VALUES ${placeholders} ON CONFLICT (currency, minutes) ${
        replacePrices ? "DO UPDATE SET amount=EXCLUDED.amount" : "DO NOTHING"}`,
      values,
    );
    if (replacePrices) {
      // Display rows only: legacy RevenueCat products, grants and balances are
      // deliberately untouched.
      await client.query("DELETE FROM website_prices WHERE minutes NOT IN (15, 60, 150, 400)");
      await client.query("ALTER TABLE website_prices ADD CONSTRAINT website_prices_minutes_check CHECK (minutes IN (10, 15, 60, 150, 200, 400, 500))");
    }
    {
      const staged = await client.query(
        "INSERT INTO website_pricing_migrations (id) VALUES ($1) ON CONFLICT DO NOTHING RETURNING id",
        ["approved-inr-prices-2026-10-12"],
      );
      if ((staged.rowCount ?? 0) > 0) {
        const stagedValues = approvedIndianPrices.flatMap(([currency, minutes, amount]) =>
          [currency, minutes, amount]);
        const stagedPlaceholders = approvedIndianPrices.map((_, i) =>
          `($${i * 3 + 1}, $${i * 3 + 2}, $${i * 3 + 3})`).join(", ");
        await client.query(
          `INSERT INTO website_prices (currency, minutes, amount) VALUES ${stagedPlaceholders}
           ON CONFLICT (currency, minutes) DO UPDATE SET amount=EXCLUDED.amount`,
          stagedValues,
        );
      }
    }
    await client.query("COMMIT");
    return { welcomeSettingsCreated: welcome.rowCount ?? 0, displayPricesCreated: prices.rowCount ?? 0 };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
