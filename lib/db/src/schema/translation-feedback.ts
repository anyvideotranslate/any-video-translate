import { index, jsonb, numeric, pgTable, text, timestamp } from "drizzle-orm/pg-core";

export const translationFeedback = pgTable("translation_feedback", {
  jobId: text("job_id").primaryKey(),
  userId: text("user_id").notNull(),
  sourceLang: text("source_lang").notNull(),
  targetLang: text("target_lang").notNull(),
  detectedLanguage: text("detected_language"),
  providersUsed: jsonb("providers_used").notNull(),
  durationSec: numeric("duration_sec").notNull(),
  rating: text("rating").notNull(),
  reason: text("reason"),
  comment: text("comment"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, t => [index("translation_feedback_date_idx").on(t.createdAt)]);

export const feedbackEmailSettings = pgTable("feedback_email_settings", {
  userId: text("user_id").primaryKey(),
  recipient: text("recipient").notNull(),
  sender: text("sender").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

export const feedbackEmailDeliveries = pgTable("feedback_email_deliveries", {
  key: text("key").primaryKey(),
  sentAt: timestamp("sent_at", { withTimezone: true }).defaultNow().notNull(),
});
