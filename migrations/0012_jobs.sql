CREATE TABLE job_locks (name TEXT PRIMARY KEY, token TEXT NOT NULL, expires_at INTEGER NOT NULL);
CREATE INDEX idx_job_runs_started ON job_runs(started_at DESC);
