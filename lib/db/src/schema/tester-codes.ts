import { sql } from "drizzle-orm";
import { pgTable, text, integer, timestamp, primaryKey, check } from "drizzle-orm/pg-core";
export const translationTesterCodes = pgTable("translation_tester_codes", {
  id: text("id").primaryKey(), codeHash: text("code_hash").notNull().unique(),
  maxUses: integer("max_uses").notNull(), uses: integer("uses").notNull().default(0),
  adminId: text("admin_id").notNull(), adminEmail: text("admin_email").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull().default(sql`now()+interval '30 days'`),
}, t => [check("tester_code_uses", sql`${t.uses} BETWEEN 0 AND ${t.maxUses}`),
  check("tester_code_limit", sql`${t.maxUses} BETWEEN 1 AND 1000`)]);
export const translationTesterRedemptions = pgTable("translation_tester_redemptions", {
  codeId: text("code_id").notNull().references(() => translationTesterCodes.id),
  userId: text("user_id").notNull(), grantId: text("grant_id").notNull().unique(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, t => [primaryKey({ columns: [t.codeId, t.userId] })]);
