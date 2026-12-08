-- Job status reported by agents (report_status): what runs in parallel, long-running or recurring.
-- One row per (connection, job key); connection_id is authoritative, label is a display snapshot.
-- Timestamps are epoch ms. Rows without a report for 30 days are purged by the daily Cron Trigger.
CREATE TABLE jobs (
  connection_id TEXT NOT NULL,
  job TEXT NOT NULL,
  label TEXT NOT NULL,
  title TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('running', 'ok', 'failed', 'waiting', 'paused')),
  schedule TEXT,
  note TEXT,
  next_run_at INTEGER,
  last_report_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (connection_id, job)
);

CREATE INDEX jobs_last_report ON jobs (last_report_at);

-- Hourly report counter per connection (rate limit; numbers only, no content). Old buckets are pruned by the Cron Trigger.
CREATE TABLE job_report_usage (
  connection_id TEXT NOT NULL,
  bucket INTEGER NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (connection_id, bucket)
);
