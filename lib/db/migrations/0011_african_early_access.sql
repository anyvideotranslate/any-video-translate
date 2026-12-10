CREATE TABLE IF NOT EXISTS african_early_access (
  email text PRIMARY KEY, enabled boolean NOT NULL DEFAULT true,
  updated_by text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS african_minute_grants (
  id text PRIMARY KEY, user_id text NOT NULL, minutes integer NOT NULL CHECK(minutes > 0 AND minutes <= 10000),
  admin_id text NOT NULL, status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','granted')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS spitch_requests (
  id text PRIMARY KEY, kind text NOT NULL CHECK(kind IN ('stt','voice','text')),
  seconds double precision NOT NULL CHECK(seconds >= 0 AND seconds <= 180),
  started_at timestamptz NOT NULL DEFAULT now(), active_until timestamptz NOT NULL,
  finished boolean NOT NULL DEFAULT false
);
CREATE INDEX IF NOT EXISTS spitch_requests_window ON spitch_requests(started_at);
CREATE TABLE IF NOT EXISTS spitch_cooldown (
  id integer PRIMARY KEY CHECK(id = 1), until_at timestamptz NOT NULL
);
