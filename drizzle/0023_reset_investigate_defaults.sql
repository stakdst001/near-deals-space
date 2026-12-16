DELETE FROM excluded_stores;
--> statement-breakpoint
DELETE FROM included_stores;
--> statement-breakpoint
DELETE FROM excluded_genres;
--> statement-breakpoint
UPDATE genre_build_states SET boosted = 0;
--> statement-breakpoint
UPDATE candidate_meta SET fallback_image_blob_key = NULL;
