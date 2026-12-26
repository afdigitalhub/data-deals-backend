-- One Mobile Money payment for many separate orders (bulk on a store link). Additive only.
CREATE TABLE IF NOT EXISTS payment_groups (
  id                BIGSERIAL PRIMARY KEY,
  reference         TEXT NOT NULL UNIQUE,
  idempotency_key   TEXT NOT NULL UNIQUE,
  store_slug        TEXT NOT NULL,
  contact_phone     TEXT,
  amount_minor      BIGINT NOT NULL CHECK (amount_minor > 0),
  currency          CHAR(3) NOT NULL DEFAULT 'GHS',
  status            TEXT NOT NULL DEFAULT 'initialized' CHECK (status IN ('initialized','success','failed','abandoned','reversed')),
  authorization_url TEXT,
  gateway_response  TEXT,
  is_test           BOOLEAN NOT NULL DEFAULT false,
  verified_at       TIMESTAMPTZ,
  paid_at           TIMESTAMPTZ,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE payments ADD COLUMN IF NOT EXISTS group_id BIGINT REFERENCES payment_groups(id);
CREATE INDEX IF NOT EXISTS payments_group_idx ON payments (group_id) WHERE group_id IS NOT NULL;
-- The "please be patient" message is sent once per order.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS patience_at TIMESTAMPTZ;
