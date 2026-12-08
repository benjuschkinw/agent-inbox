-- OAuth connections. The id is the internal identity (stored in the OAuth grant props and used
-- for every data access); the label is only a unique display name chosen on the consent screen.
-- Static-token connections are not stored here: their identity is "static-<label>".
CREATE TABLE connections (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
);

-- Questions asked by agents. Every row belongs to exactly one connection (connection_id is
-- authoritative; label is a display snapshot).
CREATE TABLE items (
  id TEXT PRIMARY KEY,
  connection_id TEXT NOT NULL,
  label TEXT NOT NULL,
  question TEXT NOT NULL,
  context TEXT NOT NULL,
  options_json TEXT,
  recommendation TEXT,
  fingerprint TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('open', 'answered', 'done', 'withdrawn')),
  answer TEXT,
  result TEXT,
  created_at INTEGER NOT NULL,
  answered_at INTEGER,
  done_at INTEGER,
  withdrawn_at INTEGER,
  -- State/column consistency, enforced by the database.
  CHECK (status != 'open' OR (answer IS NULL AND answered_at IS NULL AND done_at IS NULL AND withdrawn_at IS NULL)),
  CHECK (status != 'answered' OR (answer IS NOT NULL AND answered_at IS NOT NULL AND done_at IS NULL AND withdrawn_at IS NULL)),
  CHECK (status != 'done' OR (answer IS NOT NULL AND answered_at IS NOT NULL AND result IS NOT NULL AND done_at IS NOT NULL)),
  CHECK (status != 'withdrawn' OR (answer IS NULL AND withdrawn_at IS NOT NULL))
);

-- Idempotency: an identical item of one connection can exist only once while it is
-- still open or waiting for mark_done.
CREATE UNIQUE INDEX items_active_dedupe
  ON items (connection_id, fingerprint)
  WHERE status IN ('open', 'answered');

CREATE INDEX items_connection_status ON items (connection_id, status);
-- Creation budget (rolling window) counts every row of a connection, whatever its status.
CREATE INDEX items_connection_created ON items (connection_id, created_at);
CREATE INDEX items_status_created ON items (status, created_at);

-- Answers are never overwritten, not even by a buggy code path.
CREATE TRIGGER items_answer_immutable
BEFORE UPDATE OF answer ON items
WHEN OLD.answer IS NOT NULL AND NEW.answer IS NOT OLD.answer
BEGIN
  SELECT RAISE(ABORT, 'answer is immutable');
END;
