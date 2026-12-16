CREATE TABLE genre_build_states (
  genre TEXT PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'pending',
  progress TEXT,
  boosted INTEGER NOT NULL DEFAULT 0,
  condition_key TEXT NOT NULL,
  started_at INTEGER,
  updated_at INTEGER NOT NULL
);
