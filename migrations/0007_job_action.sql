-- report_status: what the human must do himself (action) and where (url, allow-listed schemes only).
-- Additive and nullable: a report that omits them clears them, like the other optional job fields.
ALTER TABLE jobs ADD COLUMN action TEXT;
ALTER TABLE jobs ADD COLUMN url TEXT;
