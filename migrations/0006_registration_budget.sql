-- Global daily budget for anonymous dynamic client registration (each one writes a KV key; Workers Free allows 1,000 KV writes/day).
CREATE TABLE registration_usage (
  day TEXT PRIMARY KEY,
  count INTEGER NOT NULL
);
