CREATE TABLE IF NOT EXISTS notifications(
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  category TEXT NOT NULL CHECK(category IN ('ops','guard','agent','board','job','connection','system')),
  event_type TEXT NOT NULL,
  severity TEXT NOT NULL CHECK(severity IN ('info','success','warning','critical')),
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  source_type TEXT NOT NULL DEFAULT '',
  source_id TEXT NOT NULL DEFAULT '',
  target_url TEXT NOT NULL DEFAULT '',
  case_id TEXT,
  environment TEXT NOT NULL DEFAULT '',
  dedupe_key TEXT NOT NULL DEFAULT '',
  group_key TEXT NOT NULL DEFAULT '',
  occurrences INTEGER NOT NULL DEFAULT 1,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  read_at DATETIME,
  done_at DATETIME,
  saved INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS notifications_user_seq_idx ON notifications(user_id, seq DESC);
CREATE INDEX IF NOT EXISTS notifications_user_unread_idx ON notifications(user_id, read_at);
CREATE UNIQUE INDEX IF NOT EXISTS notifications_dedupe_idx ON notifications(user_id, dedupe_key) WHERE dedupe_key <> '' AND done_at IS NULL;
CREATE TABLE IF NOT EXISTS notification_prefs(
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  category TEXT NOT NULL,
  toast INTEGER NOT NULL DEFAULT 1,
  inbox INTEGER NOT NULL DEFAULT 1,
  os INTEGER NOT NULL DEFAULT 0,
  min_severity TEXT NOT NULL DEFAULT 'info' CHECK(min_severity IN ('info','success','warning','critical')),
  PRIMARY KEY(user_id, category)
);
CREATE TABLE IF NOT EXISTS notification_settings(
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  dnd_until TEXT,
  schedule_json TEXT NOT NULL DEFAULT '{}',
  toast_duration_ms INTEGER,
  os_only_when_unfocused INTEGER NOT NULL DEFAULT 1,
  os_content_level TEXT NOT NULL DEFAULT 'generic' CHECK(os_content_level IN ('generic','detailed'))
);
