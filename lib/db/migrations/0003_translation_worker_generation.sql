-- Persist the active standalone/production worker identity so API restarts do
-- not mistake a live in-memory queue for an abandoned worker generation.
ALTER TABLE translation_credit_reservations
  ADD COLUMN IF NOT EXISTS worker_generation text;

CREATE TABLE IF NOT EXISTS translation_billing_worker (
  worker_name text PRIMARY KEY,
  generation text NOT NULL,
  worker_started_at bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE translation_billing_worker
  ADD COLUMN IF NOT EXISTS worker_started_at bigint NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS translation_credit_reservations_worker_status
  ON translation_credit_reservations (worker_generation, status);