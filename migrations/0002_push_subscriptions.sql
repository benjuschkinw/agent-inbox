-- Web Push subscriptions of the (single) human owner's browsers/devices. The endpoint is a
-- capability URL of the push service; it is never logged. The cap of 10 is enforced in the
-- application (conditional INSERT) so a flood of subscribe calls cannot grow the table.
CREATE TABLE push_subscriptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
