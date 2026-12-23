ALTER TABLE "shares" ADD COLUMN "created_by_ip_hash" text;--> statement-breakpoint
CREATE INDEX "shares_creator" ON "shares" USING btree ("created_by_ip_hash","created_at");