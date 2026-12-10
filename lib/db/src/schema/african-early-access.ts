import { boolean, check, doublePrecision, index, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
export const africanEarlyAccess = pgTable("african_early_access", {
  email: text("email").primaryKey(), enabled: boolean("enabled").notNull().default(true),
  updatedBy: text("updated_by").notNull(), updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
export const africanMinuteGrants = pgTable("african_minute_grants", {
  id: text("id").primaryKey(), userId: text("user_id").notNull(), minutes: integer("minutes").notNull(),
  adminId: text("admin_id").notNull(), status: text("status").notNull().default("pending"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [check("african_minute_grants_minutes_check", sql`${table.minutes}>0 AND ${table.minutes}<=600000`),
  check("african_minute_grants_status_check", sql`${table.status} IN ('pending','granted')`)]);
export const spitchRequests = pgTable("spitch_requests", {
  id: text("id").primaryKey(), kind: text("kind").notNull(), seconds: doublePrecision("seconds").notNull(),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  activeUntil: timestamp("active_until", { withTimezone: true }).notNull(), finished: boolean("finished").notNull().default(false),
}, table => [index("spitch_requests_window").on(table.startedAt),
  check("spitch_requests_kind_check", sql`${table.kind} IN ('stt','voice','text')`),
  check("spitch_requests_seconds_check", sql`${table.seconds}>=0 AND ${table.seconds}<=180`)]);
export const spitchCooldown = pgTable("spitch_cooldown", {
  id: integer("id").primaryKey(), untilAt: timestamp("until_at", { withTimezone: true }).notNull(),
}, table => [check("spitch_cooldown_id_check", sql`${table.id}=1`)]);
