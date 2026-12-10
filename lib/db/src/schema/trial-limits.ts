import { date, integer, pgTable, text, timestamp, primaryKey } from "drizzle-orm/pg-core";

export const trialLimitSettings = pgTable("trial_limit_settings", {
  id: integer("id").primaryKey(),
  dailyMinutes: integer("daily_minutes").notNull().default(300),
});
export const trialDailyUsage = pgTable("trial_daily_usage", {
  day: date("day", {mode:"string"}).notNull(),
  subject: text("subject").notNull(),
  preparations: integer("preparations").notNull().default(0),
  starts: integer("starts").notNull().default(0),
}, t => [primaryKey({columns:[t.day,t.subject]})]);
export const trialPreparationAdmissions = pgTable("trial_preparation_admissions", {
  day: date("day", {mode:"string"}).notNull(),
  userId: text("user_id").notNull(),
  fingerprint: text("fingerprint").notNull(),
  deviceId: text("device_id").notNull(),
  previewId: text("preview_id").notNull(),
  state: text("state").notNull().default("pending"),
  expiresAt: timestamp("expires_at", {withTimezone:true}).notNull(),
}, t => [primaryKey({columns:[t.day,t.userId,t.fingerprint]})]);
export const trialCostReservations = pgTable("trial_cost_reservations", {
  day: date("day", {mode:"string"}).notNull(),
  operation: text("operation").notNull(),
  userId: text("user_id").notNull(),
  seconds: integer("seconds").notNull(),
}, t => [primaryKey({columns:[t.day,t.operation]})]);
export const trialLimitAlerts = pgTable("trial_limit_alerts", {
  day: date("day", {mode:"string"}).notNull(),
  threshold: integer("threshold").notNull(),
  usedSeconds: integer("used_seconds").notNull(),
  limitSeconds: integer("limit_seconds").notNull(),
  createdAt: timestamp("created_at",{withTimezone:true}).defaultNow().notNull(),
  sentAt: timestamp("sent_at",{withTimezone:true}),
}, t => [primaryKey({columns:[t.day,t.threshold]})]);
