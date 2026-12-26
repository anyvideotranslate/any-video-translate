-- ADD COLUMN only.
-- job_started_at: when processing began; the 35-minute lease cap counts from here.
-- lease_lapsed_at: set when a hold was released or refunded because its lease expired.
ALTER TABLE "translation_credit_reservations"
  ADD COLUMN IF NOT EXISTS "job_started_at" timestamp with time zone;
ALTER TABLE "translation_credit_reservations"
  ADD COLUMN IF NOT EXISTS "lease_lapsed_at" timestamp with time zone;
