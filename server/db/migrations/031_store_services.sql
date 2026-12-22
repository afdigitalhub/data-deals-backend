-- Store-link purchases of AFA, Result checkers and MashUp: the visitor pays with MoMo or card (no wallet, no login).
-- The store owner (agent or reseller) adds their own markup and earns it when the order is delivered.
ALTER TABLE service_orders ALTER COLUMN user_id DROP NOT NULL;
ALTER TABLE service_orders ADD COLUMN IF NOT EXISTS store_agent_id BIGINT REFERENCES agents(id);
ALTER TABLE service_orders ADD COLUMN IF NOT EXISTS guest_email TEXT;
ALTER TABLE service_orders ADD COLUMN IF NOT EXISTS guest_phone TEXT;
ALTER TABLE service_orders ADD COLUMN IF NOT EXISTS base_price_minor BIGINT;
ALTER TABLE service_orders ADD COLUMN IF NOT EXISTS markup_minor BIGINT NOT NULL DEFAULT 0;
ALTER TABLE service_orders ADD COLUMN IF NOT EXISTS refund_pending BOOLEAN NOT NULL DEFAULT false;
-- Details the supplier needs, kept only until the supplier has been called (then cleared).
ALTER TABLE service_orders ADD COLUMN IF NOT EXISTS pending_input JSONB;
ALTER TABLE service_orders DROP CONSTRAINT IF EXISTS service_orders_status_check;
ALTER TABLE service_orders ADD CONSTRAINT service_orders_status_check CHECK (status IN ('awaiting_payment','payment_failed','sending','delivered','failed','unverified'));
ALTER TABLE service_orders DROP CONSTRAINT IF EXISTS service_orders_owner_check;
ALTER TABLE service_orders ADD CONSTRAINT service_orders_owner_check CHECK (user_id IS NOT NULL OR store_agent_id IS NOT NULL);
CREATE INDEX IF NOT EXISTS service_orders_store_idx ON service_orders (store_agent_id, id DESC) WHERE store_agent_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS service_payments (
  id                 BIGSERIAL PRIMARY KEY,
  service_order_id   BIGINT NOT NULL REFERENCES service_orders(id),
  reference          TEXT NOT NULL UNIQUE,
  provider           TEXT NOT NULL DEFAULT 'paystack',
  amount_minor       BIGINT NOT NULL CHECK (amount_minor > 0),
  currency           CHAR(3) NOT NULL DEFAULT 'GHS',
  status             TEXT NOT NULL DEFAULT 'initialized' CHECK (status IN ('initialized','success','failed','abandoned','reversed','needs_review')),
  channel            TEXT,
  gateway_response   TEXT,
  authorization_url  TEXT,
  provider_refund_id TEXT,
  is_test            BOOLEAN NOT NULL DEFAULT false,
  verified_at        TIMESTAMPTZ,
  paid_at            TIMESTAMPTZ,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS service_payments_order_idx ON service_payments (service_order_id);
CREATE INDEX IF NOT EXISTS service_payments_open_idx ON service_payments (created_at) WHERE status = 'initialized';

-- What each store adds on top of the platform price, per service (flat amount per AFA, per checker, per MashUp).
CREATE TABLE IF NOT EXISTS agent_service_prices (
  agent_id     BIGINT NOT NULL REFERENCES agents(id),
  service      TEXT NOT NULL CHECK (service IN ('afa','checker','mashup')),
  markup_minor BIGINT NOT NULL DEFAULT 0 CHECK (markup_minor >= 0 AND markup_minor <= 100000),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (agent_id, service)
);

ALTER TABLE agent_ledger DROP CONSTRAINT IF EXISTS agent_ledger_type_check;
ALTER TABLE agent_ledger ADD CONSTRAINT agent_ledger_type_check CHECK (type IN
  ('commission','withdrawal','reversal','adjustment','sale_profit','sub_profit','profit_reversal','sub_fee','spin_charge','service_profit'));
