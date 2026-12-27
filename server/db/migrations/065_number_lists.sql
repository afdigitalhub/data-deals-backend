-- Lists of MTN numbers that are checked in the background until the network answers. Additive only.
CREATE TABLE IF NOT EXISTS number_checks (
  phone      TEXT PRIMARY KEY,
  status     TEXT NOT NULL DEFAULT 'checking' CHECK (status IN ('checking','ready','refused')),
  asked_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  checked_at TIMESTAMPTZ,
  ready_at   TIMESTAMPTZ,
  checks     INT NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS number_checks_due_idx ON number_checks (checked_at NULLS FIRST) WHERE status <> 'ready';
CREATE TABLE IF NOT EXISTS number_lists (
  id         BIGSERIAL PRIMARY KEY,
  reference  TEXT NOT NULL UNIQUE,
  user_id    BIGINT REFERENCES users(id),
  store_slug TEXT,
  phones     TEXT[] NOT NULL,
  told       TEXT[] NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS number_lists_user_idx ON number_lists (user_id, id DESC) WHERE user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS number_lists_phones_idx ON number_lists USING gin (phones);
