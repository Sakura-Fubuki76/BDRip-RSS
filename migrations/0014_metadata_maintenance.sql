ALTER TABLE items ADD COLUMN metadata_checked_at INTEGER NOT NULL DEFAULT 0;
CREATE INDEX idx_items_metadata_checked ON items(metadata_checked_at) WHERE subject_id IS NOT NULL;
CREATE INDEX idx_subject_matches_expiry ON subject_matches(expires_at);
