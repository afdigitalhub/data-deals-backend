-- Month vouchers: the admin makes a code that opens (or renews) an agent store for one month, no payment needed.
CREATE TABLE IF NOT EXISTS agent_vouchers (
  id BIGSERIAL PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  months INT NOT NULL DEFAULT 1,
  note TEXT,
  created_by BIGINT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  redeemed_agent_id BIGINT REFERENCES agents(id),
  redeemed_at TIMESTAMPTZ,
  void_at TIMESTAMPTZ
);
