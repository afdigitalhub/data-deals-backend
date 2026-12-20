-- Extra services (Result checkers, AFA registration). Paid from the customer's wallet, delivered by a supplier.
CREATE TABLE IF NOT EXISTS service_orders (
  id                 BIGSERIAL PRIMARY KEY,
  reference          TEXT NOT NULL UNIQUE,
  user_id            BIGINT NOT NULL REFERENCES users(id),
  kind               TEXT NOT NULL CHECK (kind IN ('checker','afa')),
  title              TEXT NOT NULL,
  quantity           INT NOT NULL DEFAULT 1,
  price_minor        BIGINT NOT NULL CHECK (price_minor > 0),
  cost_minor         BIGINT,
  status             TEXT NOT NULL DEFAULT 'sending' CHECK (status IN ('sending','delivered','failed','unverified')),
  input              JSONB NOT NULL DEFAULT '{}',
  result             JSONB,
  supplier_id        INT REFERENCES suppliers(id),
  supplier_reference TEXT,
  note               TEXT,
  refunded           BOOLEAN NOT NULL DEFAULT false,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS service_orders_user_idx ON service_orders (user_id, id DESC);
CREATE INDEX IF NOT EXISTS service_orders_open_idx ON service_orders (status) WHERE status IN ('sending','unverified');

-- Wallet ledger can now point at a service order instead of a bundle order.
ALTER TABLE wallet_ledger ADD COLUMN IF NOT EXISTS service_order_id BIGINT REFERENCES service_orders(id);
ALTER TABLE wallet_ledger DROP CONSTRAINT IF EXISTS wallet_ledger_sign;
ALTER TABLE wallet_ledger ADD CONSTRAINT wallet_ledger_sign CHECK (
  (type = 'deposit' AND amount_minor > 0 AND deposit_id IS NOT NULL) OR
  (type = 'purchase' AND amount_minor < 0 AND (order_id IS NOT NULL OR service_order_id IS NOT NULL)) OR
  (type = 'refund' AND amount_minor > 0 AND (order_id IS NOT NULL OR service_order_id IS NOT NULL)) OR
  (type = 'adjustment' AND note IS NOT NULL AND created_by IS NOT NULL) OR
  (type = 'agent_fee' AND amount_minor < 0 AND fee_payment_id IS NOT NULL) OR
  (type = 'reward' AND amount_minor > 0 AND reward_ref IS NOT NULL) OR
  (type = 'reward_reversal' AND amount_minor < 0 AND reward_ref IS NOT NULL));
CREATE UNIQUE INDEX IF NOT EXISTS wallet_ledger_one_service_purchase ON wallet_ledger (service_order_id) WHERE type = 'purchase' AND service_order_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS wallet_ledger_one_service_refund ON wallet_ledger (service_order_id) WHERE type = 'refund' AND service_order_id IS NOT NULL;

INSERT INTO settings (key, value) VALUES ('services', '{"checker_enabled": true, "afa_enabled": true, "checker_markup_minor": 200, "afa_markup_minor": 300}') ON CONFLICT (key) DO NOTHING;
