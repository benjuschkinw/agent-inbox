-- Daily counter for the voice button (Workers AI cost bound). Only a UTC date and a number: no audio, no text.
CREATE TABLE voice_usage (
  day TEXT PRIMARY KEY,
  count INTEGER NOT NULL
);
