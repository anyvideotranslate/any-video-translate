import { check, integer, numeric, pgTable, primaryKey, varchar, text, timestamp } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

// Website display prices only. This table never grants credits or charges money.
export const websitePrices = pgTable("website_prices", {
  currency: varchar("currency", { length: 3 }).notNull(),
  minutes: integer("minutes").notNull(),
  amount: numeric("amount", { precision: 10, scale: 2 }).notNull(),
}, (t) => [
  primaryKey({ columns: [t.currency, t.minutes] }),
  check("website_prices_currency_check", sql`${t.currency} IN ('USD', 'EUR', 'GBP', 'INR')`),
  // Allow old display rows during schema publication; the versioned runtime
  // migration removes them before pricing is served. No customer data is reset.
  check("website_prices_minutes_check", sql`${t.minutes} IN (10, 15, 60, 150, 200, 400, 500)`),
  check("website_prices_amount_check", sql`${t.amount} > 0 AND ${t.amount} < 100000000`),
]);

export const websitePricingMigrations = pgTable("website_pricing_migrations", {
  id: text("id").primaryKey(),
  appliedAt: timestamp("applied_at", { withTimezone: true }).notNull().defaultNow(),
});
