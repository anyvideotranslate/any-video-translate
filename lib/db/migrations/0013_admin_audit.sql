CREATE TABLE IF NOT EXISTS admin_audit_log (
  id bigserial PRIMARY KEY,
  event_type varchar(20) NOT NULL CHECK (event_type IN ('sign_in','request')),
  user_id varchar(256),
  session_id varchar(256),
  actor_email varchar(254),
  method varchar(12) NOT NULL,
  path varchar(512) NOT NULL,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  status_code smallint,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS admin_audit_sign_in_session
  ON admin_audit_log(user_id,session_id) WHERE event_type='sign_in';
CREATE INDEX IF NOT EXISTS admin_audit_recent ON admin_audit_log(occurred_at DESC,id DESC);
