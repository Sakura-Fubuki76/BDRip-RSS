CREATE TABLE subjects (
 id INTEGER PRIMARY KEY, detail_json TEXT NOT NULL, updated_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
);
ALTER TABLE items ADD COLUMN match_method TEXT;
ALTER TABLE items ADD COLUMN matched_at INTEGER;
ALTER TABLE items ADD COLUMN match_locked INTEGER NOT NULL DEFAULT 0;
CREATE TABLE subject_matches (
 key TEXT PRIMARY KEY, result_json TEXT, expires_at INTEGER NOT NULL
);
