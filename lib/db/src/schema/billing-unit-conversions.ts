import { pgTable, text, integer, timestamp } from "drizzle-orm/pg-core";
// Durable per-wallet cross-provider journal, not a second wallet or catalog.
export const billingUnitConversions = pgTable("billing_unit_conversions", {
  operationKey:text("operation_key").primaryKey(), userId:text("user_id").notNull(),
  unitVersion:integer("unit_version").notNull(), beforeAmount:integer("before_amount").notNull(),
  expectedAmount:integer("expected_amount").notNull(),
  status:text("status").notNull().default("prepared"),
  verifiedAt:timestamp("verified_at", {withTimezone:true}),
});
