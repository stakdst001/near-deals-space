CREATE TABLE refresh_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  stage TEXT NOT NULL,
  reason TEXT,
  task_id TEXT,
  created_at INTEGER NOT NULL
);
