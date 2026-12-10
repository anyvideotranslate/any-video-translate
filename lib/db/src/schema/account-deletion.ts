import { sql } from "drizzle-orm";
import { check, index, pgTable, text, timestamp, varchar } from "drizzle-orm/pg-core";

export const accountDeletionState = pgTable(
  "account_deletion_state",
  {
    userId: text("user_id").primaryKey(),
    status: varchar("status", { length: 32 }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (table) => ({
    statusCheck: check("account_deletion_state_status_check",
      sql`${table.status} IN ('deleting','media_purged','revenuecat_deleted','clerk_deleted','deleted')`),
    pendingIndex: index("account_deletion_state_pending").on(table.status, table.updatedAt),
  }),
);