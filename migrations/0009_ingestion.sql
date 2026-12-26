ALTER TABLE feeds ADD COLUMN failure_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE feeds ADD COLUMN next_fetch_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE items ADD COLUMN updated_at INTEGER;
UPDATE items SET updated_at = fetched_at WHERE updated_at IS NULL;
CREATE INDEX idx_items_published ON items(published_at DESC, id DESC);
CREATE INDEX idx_items_timeline ON items(COALESCE(published_at,fetched_at) DESC,id DESC);
CREATE INDEX idx_items_feed_timeline ON items(feed_id,COALESCE(published_at,fetched_at) DESC,id DESC);
CREATE INDEX idx_items_subject ON items(subject_id, published_at DESC, id DESC);
CREATE INDEX idx_items_pending_order ON items(published_at, id) WHERE pushed_at IS NULL;
CREATE INDEX idx_feeds_due ON feeds(disabled, next_fetch_at, last_fetch_at);
CREATE INDEX idx_torrent_due ON items(COALESCE(torrent_checked_at, 0)) WHERE torrent_url IS NULL AND COALESCE(torrent_attempts, 0) < 20;
CREATE TRIGGER items_feed_insert BEFORE INSERT ON items
WHEN NOT EXISTS (SELECT 1 FROM feeds WHERE id=NEW.feed_id)
BEGIN SELECT RAISE(ABORT, 'Unknown feed'); END;
CREATE TRIGGER items_feed_update BEFORE UPDATE OF feed_id ON items
WHEN NOT EXISTS (SELECT 1 FROM feeds WHERE id=NEW.feed_id)
BEGIN SELECT RAISE(ABORT, 'Unknown feed'); END;
CREATE TRIGGER feeds_delete_items AFTER DELETE ON feeds
BEGIN DELETE FROM items WHERE feed_id=OLD.id; END;
