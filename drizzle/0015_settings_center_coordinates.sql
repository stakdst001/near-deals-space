ALTER TABLE settings ADD COLUMN center_lat REAL;
--> statement-breakpoint
ALTER TABLE settings ADD COLUMN center_lng REAL;
--> statement-breakpoint
ALTER TABLE editions ADD COLUMN center_lat REAL;
--> statement-breakpoint
ALTER TABLE editions ADD COLUMN center_lng REAL;
--> statement-breakpoint
UPDATE settings SET center_lat = (SELECT center_lat FROM candidate_meta WHERE candidate_meta.id = 1), center_lng = (SELECT center_lng FROM candidate_meta WHERE candidate_meta.id = 1) WHERE center_lat IS NULL AND EXISTS (SELECT 1 FROM candidate_meta WHERE candidate_meta.id = 1 AND candidate_meta.center_lat IS NOT NULL AND candidate_meta.center_lng IS NOT NULL);
--> statement-breakpoint
UPDATE editions SET center_lat = (SELECT center_lat FROM candidate_meta WHERE candidate_meta.id = 1), center_lng = (SELECT center_lng FROM candidate_meta WHERE candidate_meta.id = 1) WHERE center_lat IS NULL AND EXISTS (SELECT 1 FROM candidate_meta WHERE candidate_meta.id = 1 AND candidate_meta.center_lat IS NOT NULL AND candidate_meta.center_lng IS NOT NULL);
--> statement-breakpoint
UPDATE settings SET center_lat = 34.71076783, center_lng = 137.85155098 WHERE center_lat IS NULL AND place = '磐田駅';
--> statement-breakpoint
UPDATE editions SET center_lat = 34.71076783, center_lng = 137.85155098 WHERE center_lat IS NULL AND place = '磐田駅';
