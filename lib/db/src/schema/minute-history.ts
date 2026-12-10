import { pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";

// Support metadata only. RevenueCat remains the purchase/catalog authority.
export const minuteHistoryReferences = pgTable("minute_history_references", {
  reference: text("reference").primaryKey(),
  userId: text("user_id").notNull(),
  kind: text("kind").notNull(),
  sourceId: text("source_id").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, t => [uniqueIndex("minute_history_source_unique").on(t.userId, t.kind, t.sourceId)]);
