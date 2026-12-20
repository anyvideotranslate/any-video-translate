-- Match Replit production translation_credit_settings (unit_version=2, welcome_minutes=300, financial_state='active').
-- Inserts if absent, or upgrades the untouched fresh default (unit_version=1, welcome_minutes=5, financial_state='paused').
-- Never overwrites administrator edits.
INSERT INTO "public"."translation_credit_settings" (
  "id",
  "welcome_minutes",
  "unit_version",
  "financial_state",
  "seconds_cutover_at"
)
VALUES (1, 300, 2, 'active', now())
ON CONFLICT ("id") DO UPDATE
SET
  "welcome_minutes" = 300,
  "unit_version" = 2,
  "financial_state" = 'active',
  "seconds_cutover_at" = COALESCE("translation_credit_settings"."seconds_cutover_at", now()),
  "updated_at" = now()
WHERE
  "translation_credit_settings"."unit_version" = 1
  AND "translation_credit_settings"."welcome_minutes" = 5
  AND "translation_credit_settings"."financial_state" = 'paused';
