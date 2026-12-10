-- Additive, development first. No currency conversion or production execution.
CREATE TABLE IF NOT EXISTS guest_account_transfers (
  guest_id text PRIMARY KEY,
  user_id text NOT NULL,
  seconds integer NOT NULL CHECK (seconds >= 0 AND seconds <= 600000),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS guest_account_transfers_account ON guest_account_transfers(user_id);
CREATE TABLE IF NOT EXISTS native_auth_diagnostics (
  reference text PRIMARY KEY,
  step text NOT NULL,
  clerk_codes text NOT NULL,
  oauth_status text NOT NULL,
  app_version text NOT NULL,
  build_number text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE translation_promo_grants ALTER COLUMN expires_at DROP NOT NULL;
