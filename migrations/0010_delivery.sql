ALTER TABLE items ADD COLUMN push_status TEXT NOT NULL DEFAULT 'pending';
ALTER TABLE items ADD COLUMN push_claim TEXT;
ALTER TABLE items ADD COLUMN push_lease_until INTEGER NOT NULL DEFAULT 0;
ALTER TABLE items ADD COLUMN push_next_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE items ADD COLUMN push_error TEXT;
ALTER TABLE items ADD COLUMN message_id INTEGER;
UPDATE items SET push_status='sent' WHERE pushed_at IS NOT NULL;
CREATE INDEX idx_delivery_due ON items(push_status,push_next_at,published_at);
CREATE TABLE job_runs (
 id TEXT PRIMARY KEY, kind TEXT NOT NULL, started_at INTEGER NOT NULL, finished_at INTEGER, result TEXT, error TEXT
);
