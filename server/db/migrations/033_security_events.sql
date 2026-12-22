-- What the website's guard noticed (scanners, injection tries, password guessing) and who is blocked right now.
CREATE TABLE IF NOT EXISTS security_events (
  id          BIGSERIAL PRIMARY KEY,
  ip          TEXT NOT NULL,
  kind        TEXT NOT NULL,
  reason      TEXT NOT NULL,
  hours       INT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS security_events_created_idx ON security_events (created_at DESC);
CREATE TABLE IF NOT EXISTS banned_ips (
  ip          TEXT PRIMARY KEY,
  until       TIMESTAMPTZ NOT NULL,
  attack      BOOLEAN NOT NULL DEFAULT false,
  reason      TEXT NOT NULL DEFAULT '',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
