CREATE TABLE "share_stats" (
	"day" text PRIMARY KEY NOT NULL,
	"created" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
-- the links that exist when this runs were made before the count: put them in, by the UTC day they were made
INSERT INTO "share_stats" ("day", "created")
SELECT to_char(to_timestamp("created_at" / 1000.0) AT TIME ZONE 'UTC', 'YYYY-MM-DD'), count(*)::int FROM "shares" GROUP BY 1;
