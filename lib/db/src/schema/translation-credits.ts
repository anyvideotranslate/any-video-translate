import { sql } from "drizzle-orm";
import { bigint, boolean, check, index, integer, pgTable, text, timestamp, uniqueIndex, varchar } from "drizzle-orm/pg-core";

export const translationCreditReservations = pgTable(
  "translation_credit_reservations",
  {
    jobId: varchar("job_id", { length: 128 }).primaryKey(),
    userId: text("user_id").notNull(),
    minutes: integer("minutes").notNull(),
    partialOriginalMinutes: integer("partial_original_minutes"),
    billingExempt: boolean("billing_exempt").notNull().default(false),
    promoMinutes: integer("promo_minutes").notNull().default(0),
    promoDebited: boolean("promo_debited").notNull().default(false),
    refundedPaidMinutes: integer("refunded_paid_minutes"),
    systemFailureRefund: boolean("system_failure_refund").notNull().default(false),
    refundedPromoMinutes: integer("refunded_promo_minutes").notNull().default(0),
    refundedAt: timestamp("refunded_at", { withTimezone: true }),
    workerGeneration: text("worker_generation"),
    status: varchar("status", { length: 32 }).notNull().default("reserved"),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    jobStartedAt: timestamp("job_started_at", { withTimezone: true }),
    leaseLapsedAt: timestamp("lease_lapsed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    amountCheck: check("translation_credit_reservations_minutes_check", sql`${table.minutes}>=0`),
    statusCheck: check("translation_credit_reservations_status_check",
      sql`${table.status} IN ('reserved','settling','settlement_uncertain','settlement_applied','cancel_requested','refund_pending','settled','released','cancelled')`),
    workerStatusIndex: index("translation_credit_reservations_worker_status")
      .on(table.workerGeneration, table.status),
  }),
);

export const translationBillingWorker = pgTable("translation_billing_worker", {
  workerName: text("worker_name").primaryKey(),
  generation: text("generation").notNull(),
  // SQL literal preserves the bigint default while keeping Drizzle's schema
  // snapshot JSON-serializable during development push.
  workerStartedAt: bigint("worker_started_at", { mode: "bigint" }).notNull().default(sql`0`),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const translationStarterGrants = pgTable(
  "translation_starter_grants",
  {
    userId: text("user_id").primaryKey(),
    deviceId: varchar("device_id", { length: 256 }).notNull(),
    status: varchar("status", { length: 24 }).notNull().default("pending"),
    guestRemainingMinutes: integer("guest_remaining_minutes"),
    // Keep old-runtime inserts safe during the maintenance/schema rollout.
    // The seconds runtime explicitly supplies 300 when it claims a trial.
    grantedMinutes: integer("granted_minutes").notNull().default(5),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    statusCheck: check("translation_starter_grants_status_check", sql`${table.status} IN ('pending','uncertain','granted')`),
    deviceUnique: uniqueIndex("translation_starter_grants_device_unique").on(table.deviceId),
    guestBalanceRange: check("translation_starter_grants_guest_remaining_minutes_check",
      sql`${table.guestRemainingMinutes} BETWEEN 0 AND 600000`),
  }),
);