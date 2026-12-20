CREATE TABLE IF NOT EXISTS free_batches (
  id BIGSERIAL PRIMARY KEY,
  owner_agent_id BIGINT REFERENCES agents(id),
  created_by BIGINT NOT NULL REFERENCES users(id),
  product_id BIGINT NOT NULL REFERENCES products(id),
  network_code TEXT NOT NULL,
  data_mb INT NOT NULL,
  qty INT NOT NULL CHECK (qty > 0),
  cost_each_minor BIGINT NOT NULL CHECK (cost_each_minor > 0),
  pay_from TEXT NOT NULL CHECK (pay_from IN ('wallet','profit','platform')),
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS free_codes (
  id BIGSERIAL PRIMARY KEY,
  batch_id BIGINT NOT NULL REFERENCES free_batches(id),
  code TEXT NOT NULL UNIQUE,
  claimed_phone TEXT,
  claimed_order_id BIGINT REFERENCES orders(id),
  claimed_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS free_codes_batch_idx ON free_codes (batch_id);
CREATE INDEX IF NOT EXISTS free_batches_owner_idx ON free_batches (owner_agent_id);
ALTER TABLE agents ADD COLUMN IF NOT EXISTS free_claim_enabled BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS free_code_id BIGINT REFERENCES free_codes(id);
