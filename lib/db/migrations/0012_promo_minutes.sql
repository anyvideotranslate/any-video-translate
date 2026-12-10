CREATE TABLE IF NOT EXISTS translation_credit_settings (
  id integer PRIMARY KEY CHECK(id=1),
  welcome_minutes integer NOT NULL DEFAULT 5 CHECK(welcome_minutes BETWEEN 0 AND 10000),
  updated_by text, updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO translation_credit_settings(id) VALUES(1) ON CONFLICT DO NOTHING;
ALTER TABLE translation_starter_grants ADD COLUMN IF NOT EXISTS granted_minutes integer NOT NULL DEFAULT 5;
ALTER TABLE translation_starter_grants DROP CONSTRAINT IF EXISTS translation_starter_grants_guest_remaining_minutes_check;
ALTER TABLE translation_starter_grants ADD CONSTRAINT translation_starter_grants_guest_remaining_minutes_check CHECK(guest_remaining_minutes BETWEEN 0 AND 10000);
CREATE TABLE IF NOT EXISTS translation_promo_grants (
  id text PRIMARY KEY, user_id text NOT NULL, email text NOT NULL,
  minutes integer NOT NULL CHECK(minutes BETWEEN 1 AND 10000),
  remaining_minutes integer NOT NULL CHECK(remaining_minutes BETWEEN 0 AND minutes),
  admin_id text NOT NULL, admin_email text NOT NULL, note text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now()+interval '30 days')
);
CREATE INDEX IF NOT EXISTS translation_promo_grants_account ON translation_promo_grants(user_id,expires_at);
ALTER TABLE translation_credit_reservations ADD COLUMN IF NOT EXISTS promo_minutes integer NOT NULL DEFAULT 0;
ALTER TABLE translation_credit_reservations ADD COLUMN IF NOT EXISTS promo_debited boolean NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS translation_promo_allocations (
  job_id varchar(128) NOT NULL REFERENCES translation_credit_reservations(job_id) ON DELETE CASCADE,
  grant_id text NOT NULL REFERENCES translation_promo_grants(id),
  minutes integer NOT NULL CHECK(minutes>0),
  PRIMARY KEY(job_id,grant_id)
);
