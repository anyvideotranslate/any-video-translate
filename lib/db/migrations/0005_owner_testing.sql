ALTER TABLE translation_credit_reservations
  ADD COLUMN IF NOT EXISTS billing_exempt boolean NOT NULL DEFAULT false;