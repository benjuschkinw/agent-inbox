-- Inbox dashboard: snooze ("Später"), urgency + tag, structured context, last pickup per connection.
-- Additive only; the status CHECK constraint is untouched. A snoozed item stays status 'open' for agents.
ALTER TABLE items ADD COLUMN snoozed_at INTEGER;
ALTER TABLE items ADD COLUMN urgent INTEGER NOT NULL DEFAULT 0 CHECK (urgent IN (0, 1));
ALTER TABLE items ADD COLUMN tag TEXT;
ALTER TABLE items ADD COLUMN why TEXT;
ALTER TABLE items ADD COLUMN recommendation_reason TEXT;

-- When each connection last called check_answers (works for OAuth and static-token connections).
-- One row per connection; label is a display snapshot.
CREATE TABLE connection_pickups (
  connection_id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  last_check_at INTEGER NOT NULL
);
