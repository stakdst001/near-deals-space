DROP TABLE entry_details;
--> statement-breakpoint
DROP TABLE entries;
--> statement-breakpoint
CREATE TABLE settings (
  id INTEGER PRIMARY KEY,
  place TEXT NOT NULL,
  radius_km INTEGER NOT NULL,
  tutorial_done INTEGER NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE TABLE editions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date_label TEXT NOT NULL,
  date_iso TEXT NOT NULL,
  place TEXT NOT NULL,
  radius_km INTEGER NOT NULL,
  notes TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE deal_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  edition_id INTEGER NOT NULL,
  category TEXT NOT NULL,
  store TEXT NOT NULL,
  title TEXT NOT NULL,
  detail TEXT NOT NULL,
  url TEXT NOT NULL,
  sort_order INTEGER NOT NULL
);
