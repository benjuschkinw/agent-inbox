-- Questions with a time limit: deadline_at (epoch ms) and if_no_answer (what the agent does without
-- an answer). Additive and nullable; the status CHECK constraint is untouched.
--
-- "Expired" is NOT a status: it is derived as status = 'open' AND deadline_at <= now, exactly like
-- snoozed_at derives "Später" from an open row. Nothing has to be written when a deadline passes,
-- the agent keeps its own transitions (withdraw works, mark_done still needs an answer), and the
-- per-connection cap on active items keeps counting an expired question until its agent withdraws it.
ALTER TABLE items ADD COLUMN deadline_at INTEGER;
ALTER TABLE items ADD COLUMN if_no_answer TEXT;

-- The open lists, the history and the daily reminder all filter on this pair.
CREATE INDEX items_open_deadline ON items (deadline_at) WHERE status = 'open';

-- One row per Berlin day on which the daily reminder push went out. Cron Triggers are delivered at
-- least once, so the day is claimed atomically before sending and a repeated run stays silent.
-- Rows older than a week are deleted by the same code path.
CREATE TABLE reminder_log (
  day TEXT PRIMARY KEY,
  sent_at INTEGER NOT NULL
);
