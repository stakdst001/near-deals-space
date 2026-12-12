ALTER TABLE deal_items ADD COLUMN is_new INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE deal_items ADD COLUMN coupon_code TEXT;
