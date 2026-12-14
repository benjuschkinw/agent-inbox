-- Optional local bridge. No device name, working directory or thread ID on the server.
ALTER TABLE items ADD COLUMN route TEXT;
ALTER TABLE items ADD COLUMN delivery TEXT CHECK (delivery IN ('waiting','waking','received','failed'));
ALTER TABLE items ADD COLUMN delivery_at INTEGER;
