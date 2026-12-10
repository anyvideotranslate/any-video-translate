import { pgTable, text, integer, timestamp } from "drizzle-orm/pg-core";

export const guestAccountTransfers = pgTable("guest_account_transfers", {
  guestId: text("guest_id").primaryKey(),
  userId: text("user_id").notNull(),
  seconds: integer("seconds").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const nativeAuthDiagnostics = pgTable("native_auth_diagnostics", {
  reference: text("reference").primaryKey(),
  step: text("step").notNull(),
  clerkCodes: text("clerk_codes").notNull(),
  oauthStatus: text("oauth_status").notNull(),
  appVersion: text("app_version").notNull(),
  buildNumber: text("build_number").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
