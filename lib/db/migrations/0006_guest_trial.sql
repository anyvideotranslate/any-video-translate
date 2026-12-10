ALTER TABLE translation_starter_grants
  ADD COLUMN IF NOT EXISTS guest_remaining_minutes integer
  CHECK (guest_remaining_minutes BETWEEN 0 AND 5);
