-- Multi-instance Cloud Run lease-based orphan recovery (ADD COLUMN only).
-- Lease is 5 minutes from reserve/heartbeat, capped at 35 minutes from created_at.
ALTER TABLE "translation_credit_reservations"
  ADD COLUMN IF NOT EXISTS "lease_expires_at" timestamp with time zone;
