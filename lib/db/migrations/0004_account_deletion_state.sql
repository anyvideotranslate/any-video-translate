CREATE TABLE IF NOT EXISTS account_deletion_state (
  user_id text PRIMARY KEY,
  status varchar(32) NOT NULL
    CHECK (status IN ('deleting', 'media_purged', 'revenuecat_deleted', 'clerk_deleted', 'deleted')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

CREATE INDEX IF NOT EXISTS account_deletion_state_pending
  ON account_deletion_state (status, updated_at);