-- Baseline schema (33 tables) matching initial Supabase staging deployment.
-- Applied automatically as baselined when website_prices already exists.
CREATE TABLE "guest_account_transfers" (
	"guest_id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"seconds" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE "native_auth_diagnostics" (
	"reference" text PRIMARY KEY NOT NULL,
	"step" text NOT NULL,
	"clerk_codes" text NOT NULL,
	"oauth_status" text NOT NULL,
	"app_version" text NOT NULL,
	"build_number" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE "translation_test_quota" (
	"day" date PRIMARY KEY NOT NULL,
	"upload_intents" integer DEFAULT 0 NOT NULL,
	"jobs" integer DEFAULT 0 NOT NULL
);

CREATE TABLE "billing_cutover_runs" (
	"id" text PRIMARY KEY NOT NULL,
	"status" text NOT NULL,
	"backup_hash" text NOT NULL,
	"snapshot" jsonb NOT NULL,
	"restored" boolean DEFAULT false NOT NULL,
	"development_verified" boolean DEFAULT false NOT NULL,
	"authorized_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE "translation_billing_worker" (
	"worker_name" text PRIMARY KEY NOT NULL,
	"generation" text NOT NULL,
	"worker_started_at" bigint DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE "translation_credit_reservations" (
	"job_id" varchar(128) PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"minutes" integer NOT NULL,
	"partial_original_minutes" integer,
	"billing_exempt" boolean DEFAULT false NOT NULL,
	"promo_minutes" integer DEFAULT 0 NOT NULL,
	"promo_debited" boolean DEFAULT false NOT NULL,
	"refunded_paid_minutes" integer,
	"system_failure_refund" boolean DEFAULT false NOT NULL,
	"refunded_promo_minutes" integer DEFAULT 0 NOT NULL,
	"refunded_at" timestamp with time zone,
	"worker_generation" text,
	"status" varchar(32) DEFAULT 'reserved' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "translation_credit_reservations_minutes_check" CHECK ("translation_credit_reservations"."minutes">=0),
	CONSTRAINT "translation_credit_reservations_status_check" CHECK ("translation_credit_reservations"."status" IN ('reserved','settling','settlement_uncertain','settlement_applied','cancel_requested','refund_pending','settled','released','cancelled'))
);

CREATE TABLE "translation_starter_grants" (
	"user_id" text PRIMARY KEY NOT NULL,
	"device_id" varchar(256) NOT NULL,
	"status" varchar(24) DEFAULT 'pending' NOT NULL,
	"guest_remaining_minutes" integer,
	"granted_minutes" integer DEFAULT 5 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "translation_starter_grants_status_check" CHECK ("translation_starter_grants"."status" IN ('pending','uncertain','granted')),
	CONSTRAINT "translation_starter_grants_guest_remaining_minutes_check" CHECK ("translation_starter_grants"."guest_remaining_minutes" BETWEEN 0 AND 600000)
);

CREATE TABLE "account_deletion_state" (
	"user_id" text PRIMARY KEY NOT NULL,
	"status" varchar(32) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "account_deletion_state_status_check" CHECK ("account_deletion_state"."status" IN ('deleting','media_purged','revenuecat_deleted','clerk_deleted','deleted'))
);

CREATE TABLE "website_prices" (
	"currency" varchar(3) NOT NULL,
	"minutes" integer NOT NULL,
	"amount" numeric(10, 2) NOT NULL,
	CONSTRAINT "website_prices_currency_minutes_pk" PRIMARY KEY("currency","minutes"),
	CONSTRAINT "website_prices_currency_check" CHECK ("website_prices"."currency" IN ('USD', 'EUR', 'GBP', 'INR')),
	CONSTRAINT "website_prices_minutes_check" CHECK ("website_prices"."minutes" IN (10, 15, 60, 150, 200, 400, 500)),
	CONSTRAINT "website_prices_amount_check" CHECK ("website_prices"."amount" > 0 AND "website_prices"."amount" < 100000000)
);

CREATE TABLE "website_pricing_migrations" (
	"id" text PRIMARY KEY NOT NULL,
	"applied_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE "translation_web_history" (
	"job_id" varchar(128) PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"state" jsonb NOT NULL,
	"worker_generation" text NOT NULL,
	"watched" boolean DEFAULT false NOT NULL,
	"rating" varchar(16),
	"correction_job_id" varchar(128),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE "feedback_email_deliveries" (
	"key" text PRIMARY KEY NOT NULL,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE "feedback_email_settings" (
	"user_id" text PRIMARY KEY NOT NULL,
	"recipient" text NOT NULL,
	"sender" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE "translation_feedback" (
	"job_id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"source_lang" text NOT NULL,
	"target_lang" text NOT NULL,
	"detected_language" text,
	"providers_used" jsonb NOT NULL,
	"duration_sec" numeric NOT NULL,
	"rating" text NOT NULL,
	"reason" text,
	"comment" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE "african_early_access" (
	"email" text PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"updated_by" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE "african_minute_grants" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"minutes" integer NOT NULL,
	"admin_id" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "african_minute_grants_minutes_check" CHECK ("african_minute_grants"."minutes">0 AND "african_minute_grants"."minutes"<=600000),
	CONSTRAINT "african_minute_grants_status_check" CHECK ("african_minute_grants"."status" IN ('pending','granted'))
);

CREATE TABLE "spitch_cooldown" (
	"id" integer PRIMARY KEY NOT NULL,
	"until_at" timestamp with time zone NOT NULL,
	CONSTRAINT "spitch_cooldown_id_check" CHECK ("spitch_cooldown"."id"=1)
);

CREATE TABLE "spitch_requests" (
	"id" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"seconds" double precision NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"active_until" timestamp with time zone NOT NULL,
	"finished" boolean DEFAULT false NOT NULL,
	CONSTRAINT "spitch_requests_kind_check" CHECK ("spitch_requests"."kind" IN ('stt','voice','text')),
	CONSTRAINT "spitch_requests_seconds_check" CHECK ("spitch_requests"."seconds">=0 AND "spitch_requests"."seconds"<=180)
);

CREATE TABLE "translation_credit_settings" (
	"id" integer PRIMARY KEY NOT NULL,
	"welcome_minutes" integer DEFAULT 5 NOT NULL,
	"unit_version" integer DEFAULT 1 NOT NULL,
	"financial_state" varchar(16) DEFAULT 'paused' NOT NULL,
	"seconds_cutover_at" timestamp with time zone,
	"updated_by" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "translation_credit_settings_id_check" CHECK ("translation_credit_settings"."id"=1),
	CONSTRAINT "translation_credit_settings_welcome_minutes_check" CHECK ("translation_credit_settings"."welcome_minutes" BETWEEN 0 AND 600000),
	CONSTRAINT "translation_credit_settings_unit_version_check" CHECK ("translation_credit_settings"."unit_version" IN (1,2)),
	CONSTRAINT "translation_credit_settings_financial_state_check" CHECK ("translation_credit_settings"."financial_state" IN ('paused','active'))
);

CREATE TABLE "translation_promo_allocations" (
	"job_id" varchar(128) NOT NULL,
	"grant_id" text NOT NULL,
	"minutes" integer NOT NULL,
	CONSTRAINT "translation_promo_allocations_job_id_grant_id_pk" PRIMARY KEY("job_id","grant_id"),
	CONSTRAINT "translation_promo_allocations_minutes_check" CHECK ("translation_promo_allocations"."minutes">0)
);

CREATE TABLE "translation_promo_grants" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"email" text NOT NULL,
	"minutes" integer NOT NULL,
	"remaining_minutes" integer NOT NULL,
	"admin_id" text NOT NULL,
	"admin_email" text NOT NULL,
	"note" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone DEFAULT now()+interval '30 days',
	CONSTRAINT "translation_promo_grants_minutes_check" CHECK ("translation_promo_grants"."minutes" BETWEEN 1 AND 600000),
	CONSTRAINT "translation_promo_grants_remaining_minutes_check" CHECK ("translation_promo_grants"."remaining_minutes" BETWEEN 0 AND "translation_promo_grants"."minutes")
);

CREATE TABLE "admin_audit_log" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"event_type" varchar(20) NOT NULL,
	"user_id" varchar(256),
	"session_id" varchar(256),
	"actor_email" varchar(254),
	"method" varchar(12) NOT NULL,
	"path" varchar(512) NOT NULL,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status_code" smallint,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "admin_audit_log_event_type_check" CHECK ("admin_audit_log"."event_type" IN ('sign_in','request'))
);

CREATE TABLE "minute_history_references" (
	"reference" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"kind" text NOT NULL,
	"source_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE "translation_tester_codes" (
	"id" text PRIMARY KEY NOT NULL,
	"code_hash" text NOT NULL,
	"max_uses" integer NOT NULL,
	"uses" integer DEFAULT 0 NOT NULL,
	"admin_id" text NOT NULL,
	"admin_email" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone DEFAULT now()+interval '30 days' NOT NULL,
	CONSTRAINT "translation_tester_codes_code_hash_unique" UNIQUE("code_hash"),
	CONSTRAINT "tester_code_uses" CHECK ("translation_tester_codes"."uses" BETWEEN 0 AND "translation_tester_codes"."max_uses"),
	CONSTRAINT "tester_code_limit" CHECK ("translation_tester_codes"."max_uses" BETWEEN 1 AND 1000)
);

CREATE TABLE "translation_tester_redemptions" (
	"code_id" text NOT NULL,
	"user_id" text NOT NULL,
	"grant_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "translation_tester_redemptions_code_id_user_id_pk" PRIMARY KEY("code_id","user_id"),
	CONSTRAINT "translation_tester_redemptions_grant_id_unique" UNIQUE("grant_id")
);

CREATE TABLE "billing_unit_conversions" (
	"operation_key" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"unit_version" integer NOT NULL,
	"before_amount" integer NOT NULL,
	"expected_amount" integer NOT NULL,
	"status" text DEFAULT 'prepared' NOT NULL,
	"verified_at" timestamp with time zone
);

CREATE TABLE "provider_alert_settings" (
	"id" integer PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"sender" text NOT NULL,
	"recipient" text NOT NULL
);

CREATE TABLE "provider_incidents" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"provider" text NOT NULL,
	"status" integer NOT NULL,
	"detail" text NOT NULL,
	"reference" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone
);

CREATE TABLE "trial_cost_reservations" (
	"day" date NOT NULL,
	"operation" text NOT NULL,
	"user_id" text NOT NULL,
	"seconds" integer NOT NULL,
	CONSTRAINT "trial_cost_reservations_day_operation_pk" PRIMARY KEY("day","operation")
);

CREATE TABLE "trial_daily_usage" (
	"day" date NOT NULL,
	"subject" text NOT NULL,
	"preparations" integer DEFAULT 0 NOT NULL,
	"starts" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "trial_daily_usage_day_subject_pk" PRIMARY KEY("day","subject")
);

CREATE TABLE "trial_limit_alerts" (
	"day" date NOT NULL,
	"threshold" integer NOT NULL,
	"used_seconds" integer NOT NULL,
	"limit_seconds" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone,
	CONSTRAINT "trial_limit_alerts_day_threshold_pk" PRIMARY KEY("day","threshold")
);

CREATE TABLE "trial_limit_settings" (
	"id" integer PRIMARY KEY NOT NULL,
	"daily_minutes" integer DEFAULT 300 NOT NULL
);

CREATE TABLE "trial_preparation_admissions" (
	"day" date NOT NULL,
	"user_id" text NOT NULL,
	"fingerprint" text NOT NULL,
	"device_id" text NOT NULL,
	"preview_id" text NOT NULL,
	"state" text DEFAULT 'pending' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "trial_preparation_admissions_day_user_id_fingerprint_pk" PRIMARY KEY("day","user_id","fingerprint")
);

ALTER TABLE "translation_promo_allocations" ADD CONSTRAINT "translation_promo_allocations_job_id_translation_credit_reservations_job_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."translation_credit_reservations"("job_id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "translation_promo_allocations" ADD CONSTRAINT "translation_promo_allocations_grant_id_translation_promo_grants_id_fk" FOREIGN KEY ("grant_id") REFERENCES "public"."translation_promo_grants"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "translation_tester_redemptions" ADD CONSTRAINT "translation_tester_redemptions_code_id_translation_tester_codes_id_fk" FOREIGN KEY ("code_id") REFERENCES "public"."translation_tester_codes"("id") ON DELETE no action ON UPDATE no action;
CREATE INDEX "translation_credit_reservations_worker_status" ON "translation_credit_reservations" USING btree ("worker_generation","status");
CREATE UNIQUE INDEX "translation_starter_grants_device_unique" ON "translation_starter_grants" USING btree ("device_id");
CREATE INDEX "account_deletion_state_pending" ON "account_deletion_state" USING btree ("status","updated_at");
CREATE INDEX "translation_web_history_user_index" ON "translation_web_history" USING btree ("user_id");
CREATE INDEX "translation_feedback_date_idx" ON "translation_feedback" USING btree ("created_at");
CREATE INDEX "spitch_requests_window" ON "spitch_requests" USING btree ("started_at");
CREATE INDEX "translation_promo_grants_account" ON "translation_promo_grants" USING btree ("user_id","expires_at");
CREATE UNIQUE INDEX "admin_audit_sign_in_session" ON "admin_audit_log" USING btree ("user_id","session_id") WHERE "admin_audit_log"."event_type"='sign_in';
CREATE INDEX "admin_audit_recent" ON "admin_audit_log" USING btree ("occurred_at" DESC NULLS LAST,"id" DESC NULLS LAST);
CREATE UNIQUE INDEX "minute_history_source_unique" ON "minute_history_references" USING btree ("user_id","kind","source_id");

-- Row Level Security enabled on every public table (app connects as owner via DATABASE_URL).
ALTER TABLE "public"."guest_account_transfers" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."native_auth_diagnostics" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."translation_test_quota" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."billing_cutover_runs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."translation_billing_worker" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."translation_credit_reservations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."translation_starter_grants" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."account_deletion_state" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."website_prices" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."website_pricing_migrations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."translation_web_history" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."feedback_email_deliveries" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."feedback_email_settings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."translation_feedback" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."african_early_access" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."african_minute_grants" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."spitch_cooldown" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."spitch_requests" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."translation_credit_settings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."translation_promo_allocations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."translation_promo_grants" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."admin_audit_log" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."minute_history_references" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."translation_tester_codes" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."translation_tester_redemptions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."billing_unit_conversions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."provider_alert_settings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."provider_incidents" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."trial_cost_reservations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."trial_daily_usage" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."trial_limit_alerts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."trial_limit_settings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."trial_preparation_admissions" ENABLE ROW LEVEL SECURITY;
