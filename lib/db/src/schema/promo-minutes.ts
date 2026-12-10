import { sql } from "drizzle-orm";
import { pgTable, text, integer, timestamp, varchar, primaryKey, check, index } from "drizzle-orm/pg-core";
import { translationCreditReservations } from "./translation-credits";

export const translationCreditSettings = pgTable("translation_credit_settings", {
  id: integer("id").primaryKey(),
  welcomeMinutes: integer("welcome_minutes").notNull().default(5),
  unitVersion: integer("unit_version").notNull().default(1),
  financialState: varchar("financial_state", { length: 16 }).notNull().default("paused"),
  secondsCutoverAt: timestamp("seconds_cutover_at", { withTimezone: true }),
  updatedBy: text("updated_by"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, t => [check("translation_credit_settings_id_check", sql`${t.id}=1`),
  check("translation_credit_settings_welcome_minutes_check", sql`${t.welcomeMinutes} BETWEEN 0 AND 600000`),
  check("translation_credit_settings_unit_version_check", sql`${t.unitVersion} IN (1,2)`),
  check("translation_credit_settings_financial_state_check", sql`${t.financialState} IN ('paused','active')`)]);

export const translationPromoGrants = pgTable("translation_promo_grants", {
  id: text("id").primaryKey(), userId: text("user_id").notNull(), email: text("email").notNull(),
  minutes: integer("minutes").notNull(), remainingMinutes: integer("remaining_minutes").notNull(),
  adminId: text("admin_id").notNull(), adminEmail: text("admin_email").notNull(), note: text("note").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  // Tester bonuses expire; transferred guest funds must not acquire an expiry.
  expiresAt: timestamp("expires_at", { withTimezone: true }).default(sql`now()+interval '30 days'`),
}, t => [check("translation_promo_grants_minutes_check", sql`${t.minutes} BETWEEN 1 AND 600000`),
  check("translation_promo_grants_remaining_minutes_check", sql`${t.remainingMinutes} BETWEEN 0 AND ${t.minutes}`),
  index("translation_promo_grants_account").on(t.userId,t.expiresAt)]);

export const translationPromoAllocations = pgTable("translation_promo_allocations", {
  jobId: varchar("job_id", { length: 128 }).notNull().references(() => translationCreditReservations.jobId, { onDelete: "cascade" }),
  grantId: text("grant_id").notNull().references(() => translationPromoGrants.id),
  minutes: integer("minutes").notNull(),
}, t => [primaryKey({ columns: [t.jobId,t.grantId] }),
  check("translation_promo_allocations_minutes_check", sql`${t.minutes}>0`)]);
