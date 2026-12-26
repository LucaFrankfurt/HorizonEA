CREATE TYPE "public"."cost_category" AS ENUM('Licence', 'Subscription', 'Infrastructure', 'Operations', 'Support');--> statement-breakpoint
CREATE TYPE "public"."role" AS ENUM('viewer', 'editor', 'admin');--> statement-breakpoint
CREATE TYPE "public"."support_level" AS ENUM('Full', 'Partial');--> statement-breakpoint
CREATE TABLE "api_tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"token_hash" text NOT NULL,
	"prefix" text NOT NULL,
	"role" "role" DEFAULT 'viewer' NOT NULL,
	"created_by" text,
	"expires_at" timestamp with time zone,
	"last_used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "application_capabilities" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"application_id" uuid NOT NULL,
	"capability_id" uuid NOT NULL,
	"support_level" "support_level" DEFAULT 'Full' NOT NULL,
	"notes" text,
	"revision" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "application_costs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"application_id" uuid NOT NULL,
	"category" "cost_category" NOT NULL,
	"annual_amount" integer NOT NULL,
	"valid_from" date,
	"valid_to" date,
	"notes" text,
	"revision" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "application_costs_dates_ordered" CHECK ("application_costs"."valid_from" is null or "application_costs"."valid_to" is null or "application_costs"."valid_to" >= "application_costs"."valid_from"),
	CONSTRAINT "application_costs_amount_positive" CHECK ("application_costs"."annual_amount" >= 0)
);
--> statement-breakpoint
CREATE TABLE "audit_log" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "audit_log_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"change_id" uuid NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"actor_id" text,
	"actor_name" text NOT NULL,
	"source" text NOT NULL,
	"action" text NOT NULL,
	"collection" text,
	"record_id" uuid,
	"record_name" text,
	"before" jsonb,
	"after" jsonb,
	"cascaded" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "capabilities" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"parent_id" uuid,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "capabilities_no_self_parent" CHECK ("capabilities"."parent_id" is null or "capabilities"."parent_id" <> "capabilities"."id")
);
--> statement-breakpoint
CREATE TABLE "notification_log" (
	"key" text PRIMARY KEY NOT NULL,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "saved_views" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"path" text NOT NULL,
	"query" text NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sessions" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" text NOT NULL,
	"name" text NOT NULL,
	"role" "role" DEFAULT 'viewer' NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"oidc_issuer" text,
	"oidc_subject" text,
	"password_hash" text,
	"last_login_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "webhook_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"webhook_id" uuid NOT NULL,
	"event" text NOT NULL,
	"payload" jsonb NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now(),
	"delivered_at" timestamp with time zone,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "webhooks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"url" text NOT NULL,
	"secret" text NOT NULL,
	"events" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "application_assets" ADD COLUMN "revision" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "application_technologies" ADD COLUMN "revision" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "applications" ADD COLUMN "revision" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "assets" ADD COLUMN "revision" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "initiative_items" ADD COLUMN "revision" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "initiative_phases" ADD COLUMN "revision" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "initiatives" ADD COLUMN "revision" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "interfaces" ADD COLUMN "revision" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "technologies" ADD COLUMN "eol_product" text;--> statement-breakpoint
ALTER TABLE "technologies" ADD COLUMN "eol_cycle" text;--> statement-breakpoint
ALTER TABLE "technologies" ADD COLUMN "eol_checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "technologies" ADD COLUMN "revision" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "application_capabilities" ADD CONSTRAINT "application_capabilities_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_capabilities" ADD CONSTRAINT "application_capabilities_capability_id_capabilities_id_fk" FOREIGN KEY ("capability_id") REFERENCES "public"."capabilities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_costs" ADD CONSTRAINT "application_costs_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "capabilities" ADD CONSTRAINT "capabilities_parent_id_capabilities_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."capabilities"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_webhook_id_webhooks_id_fk" FOREIGN KEY ("webhook_id") REFERENCES "public"."webhooks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "api_tokens_hash_uq" ON "api_tokens" USING btree ("token_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "application_capabilities_uq" ON "application_capabilities" USING btree ("application_id","capability_id");--> statement-breakpoint
CREATE INDEX "application_capabilities_capability_idx" ON "application_capabilities" USING btree ("capability_id");--> statement-breakpoint
CREATE INDEX "application_costs_application_idx" ON "application_costs" USING btree ("application_id");--> statement-breakpoint
CREATE INDEX "audit_log_record_idx" ON "audit_log" USING btree ("collection","record_id");--> statement-breakpoint
CREATE INDEX "audit_log_change_idx" ON "audit_log" USING btree ("change_id");--> statement-breakpoint
CREATE INDEX "audit_log_at_idx" ON "audit_log" USING btree ("at");--> statement-breakpoint
CREATE UNIQUE INDEX "capabilities_name_uq" ON "capabilities" USING btree ("name");--> statement-breakpoint
CREATE INDEX "capabilities_parent_idx" ON "capabilities" USING btree ("parent_id");--> statement-breakpoint
CREATE UNIQUE INDEX "saved_views_name_uq" ON "saved_views" USING btree ("path","name");--> statement-breakpoint
CREATE INDEX "sessions_user_idx" ON "sessions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "sessions_expires_idx" ON "sessions" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "users_email_uq" ON "users" USING btree (lower("email"));--> statement-breakpoint
CREATE UNIQUE INDEX "users_oidc_uq" ON "users" USING btree ("oidc_issuer","oidc_subject");--> statement-breakpoint
CREATE INDEX "webhook_deliveries_due_idx" ON "webhook_deliveries" USING btree ("next_attempt_at");--> statement-breakpoint
CREATE INDEX "webhook_deliveries_webhook_idx" ON "webhook_deliveries" USING btree ("webhook_id");--> statement-breakpoint
CREATE INDEX "assets_operating_system_idx" ON "assets" USING btree ("operating_system_id");--> statement-breakpoint
CREATE INDEX "initiative_items_source_application_idx" ON "initiative_items" USING btree ("source_application_id");--> statement-breakpoint
CREATE INDEX "initiative_items_target_application_idx" ON "initiative_items" USING btree ("target_application_id");--> statement-breakpoint
CREATE INDEX "initiative_items_source_technology_idx" ON "initiative_items" USING btree ("source_technology_id");--> statement-breakpoint
CREATE INDEX "initiative_items_target_technology_idx" ON "initiative_items" USING btree ("target_technology_id");--> statement-breakpoint
ALTER TABLE "applications" ADD CONSTRAINT "applications_dates_ordered" CHECK ("applications"."go_live_date" is null or "applications"."planned_eol_date" is null or "applications"."planned_eol_date" >= "applications"."go_live_date") NOT VALID;--> statement-breakpoint
ALTER TABLE "initiative_items" ADD CONSTRAINT "initiative_items_kind_matches" CHECK (case when "initiative_items"."kind" = 'Application'
        then "initiative_items"."source_technology_id" is null and "initiative_items"."target_technology_id" is null and num_nonnulls("initiative_items"."source_application_id", "initiative_items"."target_application_id") > 0
        else "initiative_items"."source_application_id" is null and "initiative_items"."target_application_id" is null and num_nonnulls("initiative_items"."source_technology_id", "initiative_items"."target_technology_id") > 0 end) NOT VALID;--> statement-breakpoint
ALTER TABLE "initiative_phases" ADD CONSTRAINT "initiative_phases_dates_ordered" CHECK ("initiative_phases"."start_date" is null or "initiative_phases"."end_date" is null or "initiative_phases"."end_date" >= "initiative_phases"."start_date") NOT VALID;--> statement-breakpoint
ALTER TABLE "initiatives" ADD CONSTRAINT "initiatives_dates_ordered" CHECK ("initiatives"."start_date" is null or "initiatives"."target_date" is null or "initiatives"."target_date" >= "initiatives"."start_date") NOT VALID;--> statement-breakpoint
ALTER TABLE "technologies" ADD CONSTRAINT "technologies_eol_ordered" CHECK ("technologies"."release_date" is null or "technologies"."eol_date" is null or "technologies"."eol_date" >= "technologies"."release_date") NOT VALID;--> statement-breakpoint
ALTER TABLE "technologies" ADD CONSTRAINT "technologies_extended_support_ordered" CHECK ("technologies"."eol_date" is null or "technologies"."extended_support_end_date" is null or "technologies"."extended_support_end_date" >= "technologies"."eol_date") NOT VALID;