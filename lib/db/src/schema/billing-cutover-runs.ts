import { pgTable, text, jsonb, boolean, timestamp } from "drizzle-orm/pg-core";
// Recovery evidence stays in private application storage, not a public file.
export const billingCutoverRuns = pgTable("billing_cutover_runs", {
  id: text("id").primaryKey(),
  status: text("status").notNull(),
  backupHash: text("backup_hash").notNull(),
  snapshot: jsonb("snapshot").notNull(),
  restored: boolean("restored").notNull().default(false),
  developmentVerified: boolean("development_verified").notNull().default(false),
  authorizedBy: text("authorized_by").notNull(),
  createdAt: timestamp("created_at", {withTimezone:true}).notNull().defaultNow(),
});
