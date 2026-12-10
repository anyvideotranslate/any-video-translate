ALTER TABLE translation_credit_reservations
  ADD COLUMN IF NOT EXISTS partial_original_minutes integer;
