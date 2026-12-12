CREATE TABLE candidate_meta (
  id INTEGER PRIMARY KEY,
  place TEXT NOT NULL,
  radius_km INTEGER NOT NULL,
  enumerated_date_iso TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE candidate_stores (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store TEXT NOT NULL,
  genre TEXT NOT NULL,
  address TEXT,
  url TEXT,
  sort_order INTEGER NOT NULL
);
