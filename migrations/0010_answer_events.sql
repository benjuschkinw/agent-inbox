-- One callback per question. Its URL and transient signing material live only
-- in a separate, expiring namespace in the OAuth KV binding.
CREATE TABLE answer_events (
  item_id TEXT PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE,
  connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
  subscription_id TEXT NOT NULL UNIQUE,
  grant_id TEXT NOT NULL,
  generation TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  verified_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt INTEGER NOT NULL DEFAULT 0,
  finished INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX answer_events_due ON answer_events(finished, next_attempt, expires_at);

-- Reserve the answer atomically. Even after unsubscribe or expiry, a general
-- poll from a different conversation must not collect or acknowledge it.
CREATE TRIGGER reserve_answer_event AFTER INSERT ON answer_events
BEGIN
  UPDATE items SET delivery='waiting'
    WHERE id=NEW.item_id AND connection_id=NEW.connection_id AND route IS NULL AND delivery IS NULL;
END;
