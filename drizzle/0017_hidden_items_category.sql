ALTER TABLE hidden_sales ADD COLUMN category TEXT NOT NULL DEFAULT 'sale';
--> statement-breakpoint
DROP INDEX hidden_sales_key;
--> statement-breakpoint
CREATE UNIQUE INDEX hidden_sales_key ON hidden_sales (category, store, title);
