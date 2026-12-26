CREATE TABLE IF NOT EXISTS feeds (
  id            TEXT PRIMARY KEY,
  url           TEXT NOT NULL UNIQUE,
  title         TEXT,
  site_url      TEXT,
  etag          TEXT,
  last_modified TEXT,
  last_fetch_at INTEGER,
  last_error    TEXT,
  disabled      INTEGER NOT NULL DEFAULT 0,
  created_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS items (
  id           TEXT PRIMARY KEY,
  feed_id      TEXT NOT NULL,
  guid         TEXT NOT NULL,
  title        TEXT NOT NULL,
  link         TEXT,
  published_at INTEGER,
  summary      TEXT,
  fetched_at   INTEGER NOT NULL,
  pushed_at    INTEGER
);

CREATE INDEX IF NOT EXISTS idx_items_feed ON items(feed_id, published_at DESC);
CREATE INDEX IF NOT EXISTS idx_items_pending ON items(pushed_at) WHERE pushed_at IS NULL;
