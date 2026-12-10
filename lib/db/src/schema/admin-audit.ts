import { sql } from "drizzle-orm";
import { pgTable, bigserial, varchar, jsonb, smallint, timestamp, uniqueIndex, index, check } from "drizzle-orm/pg-core";

export const adminAuditLog = pgTable("admin_audit_log", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  eventType: varchar("event_type", { length: 20 }).notNull(),
  userId: varchar("user_id", { length: 256 }),
  sessionId: varchar("session_id", { length: 256 }),
  actorEmail: varchar("actor_email", { length: 254 }),
  method: varchar("method", { length: 12 }).notNull(),
  path: varchar("path", { length: 512 }).notNull(),
  details: jsonb("details").notNull().default({}),
  statusCode: smallint("status_code"),
  occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
  completedAt: timestamp("completed_at", { withTimezone: true }),
}, t => [
  check("admin_audit_log_event_type_check", sql`${t.eventType} IN ('sign_in','request')`),
  uniqueIndex("admin_audit_sign_in_session").on(t.userId,t.sessionId).where(sql`${t.eventType}='sign_in'`),
  index("admin_audit_recent").on(t.occurredAt.desc(),t.id.desc()),
]);
