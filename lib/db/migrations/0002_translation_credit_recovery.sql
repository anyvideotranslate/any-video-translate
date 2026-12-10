-- Upgrade existing installations without discarding holds or starter claims.
ALTER TABLE translation_credit_reservations
  ALTER COLUMN status TYPE varchar(32),
  DROP CONSTRAINT IF EXISTS translation_credit_reservations_status_check,
  DROP CONSTRAINT IF EXISTS translation_credit_reservations_minutes_check;
ALTER TABLE translation_credit_reservations
  ADD CONSTRAINT translation_credit_reservations_status_check
    CHECK (status IN (
      'reserved', 'settling', 'settlement_uncertain', 'settlement_applied',
      'cancel_requested', 'refund_pending', 'settled', 'released', 'cancelled'
    )),
  ADD CONSTRAINT translation_credit_reservations_minutes_check CHECK (minutes >= 0);

ALTER TABLE translation_starter_grants
  ALTER COLUMN status TYPE varchar(24),
  DROP CONSTRAINT IF EXISTS translation_starter_grants_status_check;
ALTER TABLE translation_starter_grants
  ADD CONSTRAINT translation_starter_grants_status_check
    CHECK (status IN ('pending', 'uncertain', 'granted'));

-- Existing rows in reserved were pre-debit holds; retain them for startup
-- reconciliation, which releases orphaned reservations as tombstones.