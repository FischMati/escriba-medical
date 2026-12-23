CREATE TABLE "create_hits" (
	"ip" text NOT NULL,
	"hour" bigint NOT NULL,
	"n" integer NOT NULL,
	CONSTRAINT "create_hits_ip_hour_pk" PRIMARY KEY("ip","hour")
);
--> statement-breakpoint
CREATE TABLE "shares" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_hash" text NOT NULL,
	"summary" jsonb NOT NULL,
	"transcript" jsonb,
	"expires_at" bigint NOT NULL,
	"created_at" bigint NOT NULL,
	"updated_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE INDEX "shares_expires_at" ON "shares" USING btree ("expires_at");