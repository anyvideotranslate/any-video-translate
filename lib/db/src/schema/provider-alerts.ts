import { bigserial, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";

export const providerAlertSettings = pgTable("provider_alert_settings", {
  id: integer("id").primaryKey(),
  userId: text("user_id").notNull(),
  sender: text("sender").notNull(),
  recipient: text("recipient").notNull(),
});
export const providerIncidents = pgTable("provider_incidents", {
  id: bigserial("id", {mode: "number"}).primaryKey(),
  provider: text("provider").notNull(),
  status: integer("status").notNull(),
  detail: text("detail").notNull(),
  reference: text("reference"),
  createdAt: timestamp("created_at", {withTimezone: true}).defaultNow().notNull(),
  sentAt: timestamp("sent_at", {withTimezone: true}),
});
