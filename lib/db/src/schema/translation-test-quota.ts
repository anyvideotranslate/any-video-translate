import { date, integer, pgTable } from "drizzle-orm/pg-core";

// A shared daily cap for the temporary, unauthenticated phone-testing API.
// Keeping this in PostgreSQL makes admission atomic across server restarts
// and prevents multiple instances from each spending the full allowance.
export const translationTestQuota = pgTable("translation_test_quota", {
  day: date("day", { mode: "string" }).primaryKey(),
  uploadIntents: integer("upload_intents").notNull().default(0),
  jobs: integer("jobs").notNull().default(0),
});