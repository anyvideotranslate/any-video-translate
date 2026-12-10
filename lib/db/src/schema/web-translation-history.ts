import { boolean, index, jsonb, pgTable, text, timestamp, varchar } from "drizzle-orm/pg-core";

export const webTranslationHistory = pgTable("translation_web_history", {
  jobId: varchar("job_id", { length: 128 }).primaryKey(),
  userId: text("user_id").notNull(),
  state: jsonb("state").notNull(),
  workerGeneration: text("worker_generation").notNull(),
  watched: boolean("watched").notNull().default(false),
  rating: varchar("rating", { length: 16 }),
  correctionJobId: varchar("correction_job_id", { length: 128 }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, t => [index("translation_web_history_user_index").on(t.userId)]);
