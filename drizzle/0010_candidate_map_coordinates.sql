ALTER TABLE candidate_stores ADD COLUMN lat REAL;
--> statement-breakpoint
ALTER TABLE candidate_stores ADD COLUMN lng REAL;
--> statement-breakpoint
ALTER TABLE candidate_meta ADD COLUMN center_lat REAL;
--> statement-breakpoint
ALTER TABLE candidate_meta ADD COLUMN center_lng REAL;
--> statement-breakpoint
ALTER TABLE candidate_meta ADD COLUMN fallback_image_blob_key TEXT;
