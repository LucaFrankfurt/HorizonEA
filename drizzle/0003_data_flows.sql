CREATE TYPE "public"."data_classification" AS ENUM('Public', 'Internal', 'Confidential', 'Restricted');--> statement-breakpoint
CREATE TYPE "public"."data_direction" AS ENUM('Source to target', 'Target to source', 'Both ways');--> statement-breakpoint
CREATE TABLE "connection_flows" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"connection_id" uuid NOT NULL,
	"from_item_id" uuid NOT NULL,
	"to_item_id" uuid NOT NULL,
	"evidence" text NOT NULL,
	"protocol" text,
	"detail" text,
	"calls" integer,
	"ignored" boolean DEFAULT false NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "data_objects" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"classification" "data_classification" DEFAULT 'Internal' NOT NULL,
	"personal_data" boolean DEFAULT false NOT NULL,
	"leading_application_id" uuid,
	"owner" text,
	"revision" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "interface_data_objects" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"interface_id" uuid NOT NULL,
	"data_object_id" uuid NOT NULL,
	"direction" "data_direction" DEFAULT 'Source to target' NOT NULL,
	"notes" text,
	"revision" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DROP INDEX "application_assets_uq";--> statement-breakpoint
ALTER TABLE "application_assets" ADD COLUMN "environment" "environment";--> statement-breakpoint
ALTER TABLE "application_assets" ADD COLUMN "address" text;--> statement-breakpoint
ALTER TABLE "application_assets" ADD COLUMN "entry_application_id" uuid;--> statement-breakpoint
ALTER TABLE "application_assets" ADD COLUMN "architecture_state" "architecture_state" DEFAULT 'Both' NOT NULL;--> statement-breakpoint
ALTER TABLE "connection_items" ADD COLUMN "record_collection" text;--> statement-breakpoint
ALTER TABLE "connections" ADD COLUMN "read_addresses" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "interfaces" ADD COLUMN "via_application_id" uuid;--> statement-breakpoint
ALTER TABLE "connection_flows" ADD CONSTRAINT "connection_flows_connection_id_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connection_flows" ADD CONSTRAINT "connection_flows_from_item_id_connection_items_id_fk" FOREIGN KEY ("from_item_id") REFERENCES "public"."connection_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connection_flows" ADD CONSTRAINT "connection_flows_to_item_id_connection_items_id_fk" FOREIGN KEY ("to_item_id") REFERENCES "public"."connection_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data_objects" ADD CONSTRAINT "data_objects_leading_application_id_applications_id_fk" FOREIGN KEY ("leading_application_id") REFERENCES "public"."applications"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interface_data_objects" ADD CONSTRAINT "interface_data_objects_interface_id_interfaces_id_fk" FOREIGN KEY ("interface_id") REFERENCES "public"."interfaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interface_data_objects" ADD CONSTRAINT "interface_data_objects_data_object_id_data_objects_id_fk" FOREIGN KEY ("data_object_id") REFERENCES "public"."data_objects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "connection_flows_uq" ON "connection_flows" USING btree ("from_item_id","to_item_id","evidence");--> statement-breakpoint
CREATE INDEX "connection_flows_connection_idx" ON "connection_flows" USING btree ("connection_id");--> statement-breakpoint
CREATE UNIQUE INDEX "data_objects_name_uq" ON "data_objects" USING btree ("name");--> statement-breakpoint
CREATE UNIQUE INDEX "interface_data_objects_uq" ON "interface_data_objects" USING btree ("interface_id","data_object_id");--> statement-breakpoint
CREATE INDEX "interface_data_objects_object_idx" ON "interface_data_objects" USING btree ("data_object_id");--> statement-breakpoint
ALTER TABLE "application_assets" ADD CONSTRAINT "application_assets_entry_application_id_applications_id_fk" FOREIGN KEY ("entry_application_id") REFERENCES "public"."applications"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interfaces" ADD CONSTRAINT "interfaces_via_application_id_applications_id_fk" FOREIGN KEY ("via_application_id") REFERENCES "public"."applications"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "application_assets_environment_uq" ON "application_assets" USING btree ("application_id","asset_id","environment") WHERE "application_assets"."environment" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "application_assets_uq" ON "application_assets" USING btree ("application_id","asset_id") WHERE "application_assets"."environment" is null;