ALTER TABLE deal_items ADD COLUMN is_preview INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
UPDATE deal_items SET is_preview = 1 WHERE category = 'preview';
--> statement-breakpoint
UPDATE deal_items SET category = 'new_store'
WHERE category = 'preview'
  AND (title LIKE '%新店%' OR title LIKE '%オープン%' OR detail LIKE '%オープン%');
--> statement-breakpoint
UPDATE deal_items SET category = 'event'
WHERE category = 'preview'
  AND (title LIKE '%イベント%' OR detail LIKE '%開催%');
--> statement-breakpoint
UPDATE deal_items SET category = 'sale' WHERE category = 'preview';
