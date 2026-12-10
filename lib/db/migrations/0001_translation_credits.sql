CREATE TABLE IF NOT EXISTS translation_credit_reservations (
  job_id varchar(128) PRIMARY KEY,
  user_id text NOT NULL,
  minutes integer NOT NULL CHECK (minutes >= 0),
  worker_generation text,
  status varchar(32) NOT NULL DEFAULT 'reserved'
    CHECK (status IN (
      'reserved', 'settling', 'settlement_uncertain', 'settlement_applied',
      'cancel_requested', 'refund_pending', 'settled', 'released', 'cancelled'
    )),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS translation_credit_reservations_user_status
  ON translation_credit_reservations (user_id, status);
CREATE INDEX IF NOT EXISTS translation_credit_reservations_worker_status
  ON translation_credit_reservations (worker_generation, status);

CREATE TABLE IF NOT EXISTS translation_billing_worker (
  worker_name text PRIMARY KEY,
  generation text NOT NULL,
  worker_started_at bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS translation_starter_grants (
  user_id text PRIMARY KEY,
  device_id varchar(256) NOT NULL UNIQUE,
  status varchar(24) NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'uncertain', 'granted')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);