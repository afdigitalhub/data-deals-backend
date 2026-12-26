-- The owner's morning report: what was made, to whom it went, and whether it really left. One row per report, channel and person, so nothing is sent twice.
CREATE TABLE IF NOT EXISTS report_runs (
  id          BIGSERIAL PRIMARY KEY,
  day         DATE NOT NULL UNIQUE,
  title       TEXT NOT NULL,
  body        TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS report_deliveries (
  id          BIGSERIAL PRIMARY KEY,
  run_id      BIGINT NOT NULL REFERENCES report_runs(id),
  channel     TEXT NOT NULL CHECK (channel IN ('inbox','phone','email')),
  recipient   TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting','sent','failed')),
  attempts    INT NOT NULL DEFAULT 0,
  last_error  TEXT,
  sent_at     TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (run_id, channel, recipient)
);
INSERT INTO settings (key, value) VALUES ('morning_report', '{"enabled":true,"hour":7,"email":true,"phone":true}') ON CONFLICT (key) DO NOTHING;
