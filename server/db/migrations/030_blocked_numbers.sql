-- Numbers the supplier says are not verified, which we could not take payment for. A record for the admin to check later.
CREATE TABLE IF NOT EXISTS blocked_numbers (
  id bigserial PRIMARY KEY,
  phone text NOT NULL,
  network_code text NOT NULL,
  attempts int NOT NULL DEFAULT 1,
  first_seen timestamptz NOT NULL DEFAULT now(),
  last_seen timestamptz NOT NULL DEFAULT now(),
  last_store_id bigint REFERENCES agents(id) ON DELETE SET NULL,
  last_source text,
  UNIQUE (phone, network_code)
);
CREATE INDEX IF NOT EXISTS blocked_numbers_last_idx ON blocked_numbers (last_seen DESC);
