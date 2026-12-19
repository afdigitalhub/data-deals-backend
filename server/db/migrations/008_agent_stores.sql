-- Agent stores and sub-agents. Builds on the existing agents, agent_ledger and agent_withdrawals tables.
-- Additive: existing rows and values are kept; CHECK constraints are only widened.

-- ---------- Agents become store owners ----------
ALTER TABLE agents ADD COLUMN IF NOT EXISTS store_name TEXT;
ALTER TABLE agents ADD COLUMN IF NOT EXISTS slug TEXT;
ALTER TABLE agents ADD COLUMN IF NOT EXISTS whatsapp TEXT;
ALTER TABLE agents ADD COLUMN IF NOT EXISTS logo_data TEXT;                 -- small data: URL, optional
ALTER TABLE agents ADD COLUMN IF NOT EXISTS store_open BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE agents ADD COLUMN IF NOT EXISTS parent_agent_id BIGINT REFERENCES agents(id);
ALTER TABLE agents ADD COLUMN IF NOT EXISTS plan TEXT NOT NULL DEFAULT 'free';
ALTER TABLE agents ADD COLUMN IF NOT EXISTS fee_minor BIGINT NOT NULL DEFAULT 0;
ALTER TABLE agents ADD COLUMN IF NOT EXISTS paid_until TIMESTAMPTZ;
ALTER TABLE agents ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ;
ALTER TABLE agents ADD COLUMN IF NOT EXISTS approved_by BIGINT REFERENCES users(id);
ALTER TABLE agents ADD COLUMN IF NOT EXISTS status_note TEXT;
-- Sub-agent recruitment settings (only used by top-level agents)
ALTER TABLE agents ADD COLUMN IF NOT EXISTS recruit_fee_minor BIGINT NOT NULL DEFAULT 0;
ALTER TABLE agents ADD COLUMN IF NOT EXISTS max_subagents INT NOT NULL DEFAULT 50;
ALTER TABLE agents ADD COLUMN IF NOT EXISTS auto_approve_subagents BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE agents ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();
CREATE UNIQUE INDEX IF NOT EXISTS agents_slug_uq ON agents (lower(slug)) WHERE slug IS NOT NULL;
CREATE INDEX IF NOT EXISTS agents_parent_idx ON agents (parent_agent_id) WHERE parent_agent_id IS NOT NULL;

ALTER TABLE agents DROP CONSTRAINT IF EXISTS agents_status_check;
ALTER TABLE agents ADD CONSTRAINT agents_status_check CHECK (status IN ('pending_payment','pending','active','paused','rejected','suspended'));
ALTER TABLE agents DROP CONSTRAINT IF EXISTS agents_plan_check;
ALTER TABLE agents ADD CONSTRAINT agents_plan_check CHECK (plan IN ('free','one_time','monthly','sub'));
ALTER TABLE agents ADD CONSTRAINT agents_not_own_parent CHECK (parent_agent_id IS NULL OR parent_agent_id <> id);

-- ---------- Prices ----------
-- Admin: what an agent pays per bundle (when missing, retail minus the default agent discount %).
CREATE TABLE IF NOT EXISTS agent_cost_prices (
  product_id  BIGINT PRIMARY KEY REFERENCES products(id),
  price_minor BIGINT NOT NULL CHECK (price_minor > 0),
  updated_by  BIGINT REFERENCES users(id),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Agent: selling price in their store (when missing, the normal retail price).
CREATE TABLE IF NOT EXISTS agent_prices (
  agent_id    BIGINT NOT NULL REFERENCES agents(id),
  product_id  BIGINT NOT NULL REFERENCES products(id),
  price_minor BIGINT NOT NULL CHECK (price_minor > 0),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (agent_id, product_id)
);
-- Agent: what their sub-agents pay per bundle (when missing, the agent's own cost).
CREATE TABLE IF NOT EXISTS agent_sub_prices (
  agent_id    BIGINT NOT NULL REFERENCES agents(id),
  product_id  BIGINT NOT NULL REFERENCES products(id),
  price_minor BIGINT NOT NULL CHECK (price_minor > 0),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (agent_id, product_id)
);

-- ---------- Store orders ----------
ALTER TABLE orders ADD COLUMN IF NOT EXISTS agent_cost_minor BIGINT;           -- what the selling agent pays
ALTER TABLE orders ADD COLUMN IF NOT EXISTS agent_profit_minor BIGINT NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS parent_agent_id BIGINT REFERENCES agents(id);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS parent_cost_minor BIGINT;          -- the parent agent's own cost
ALTER TABLE orders ADD COLUMN IF NOT EXISTS parent_profit_minor BIGINT NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS via_store BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS cancelled_by_user_id BIGINT REFERENCES users(id);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS orders_agent_idx ON orders (agent_id, created_at DESC) WHERE agent_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS orders_parent_agent_idx ON orders (parent_agent_id, created_at DESC) WHERE parent_agent_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS orders_cancelled_idx ON orders (cancelled_at DESC) WHERE cancelled_at IS NOT NULL;

-- ---------- Fees (agent subscription and sub-agent registration) ----------
CREATE TABLE IF NOT EXISTS agent_fee_payments (
  id                  BIGSERIAL PRIMARY KEY,
  reference           TEXT NOT NULL UNIQUE,              -- AF… (Paystack reference too)
  agent_id            BIGINT NOT NULL REFERENCES agents(id),
  user_id             BIGINT NOT NULL REFERENCES users(id),
  kind                TEXT NOT NULL CHECK (kind IN ('signup','renewal','sub_registration')),
  method              TEXT NOT NULL CHECK (method IN ('wallet','paystack')),
  amount_minor        BIGINT NOT NULL CHECK (amount_minor > 0),
  currency            CHAR(3) NOT NULL DEFAULT 'GHS',
  status              TEXT NOT NULL DEFAULT 'initialized' CHECK (status IN ('initialized','success','failed','abandoned','needs_review')),
  payee_agent_id      BIGINT REFERENCES agents(id),     -- sub-agent registration: the recruiting agent is paid
  authorization_url   TEXT,
  channel             TEXT,
  gateway_response    TEXT,
  is_test             BOOLEAN NOT NULL DEFAULT false,
  verified_at         TIMESTAMPTZ,
  paid_at             TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS agent_fee_payments_agent_idx ON agent_fee_payments (agent_id, id DESC);

-- Wallet can now also pay agent fees.
ALTER TABLE wallet_ledger ADD COLUMN IF NOT EXISTS fee_payment_id BIGINT REFERENCES agent_fee_payments(id);
ALTER TABLE wallet_ledger DROP CONSTRAINT IF EXISTS wallet_ledger_type_check;
ALTER TABLE wallet_ledger ADD CONSTRAINT wallet_ledger_type_check CHECK (type IN ('deposit','purchase','refund','adjustment','agent_fee'));
ALTER TABLE wallet_ledger DROP CONSTRAINT IF EXISTS wallet_ledger_sign;
ALTER TABLE wallet_ledger ADD CONSTRAINT wallet_ledger_sign CHECK (
    (type = 'deposit' AND amount_minor > 0 AND deposit_id IS NOT NULL) OR
    (type = 'purchase' AND amount_minor < 0 AND order_id IS NOT NULL) OR
    (type = 'refund' AND amount_minor > 0 AND order_id IS NOT NULL) OR
    (type = 'adjustment' AND note IS NOT NULL AND created_by IS NOT NULL) OR
    (type = 'agent_fee' AND amount_minor < 0 AND fee_payment_id IS NOT NULL));
CREATE UNIQUE INDEX IF NOT EXISTS wallet_ledger_one_fee ON wallet_ledger (fee_payment_id) WHERE type = 'agent_fee';

-- ---------- Agent earnings ledger ----------
ALTER TABLE agent_ledger ADD COLUMN IF NOT EXISTS fee_payment_id BIGINT REFERENCES agent_fee_payments(id);
ALTER TABLE agent_ledger DROP CONSTRAINT IF EXISTS agent_ledger_type_check;
ALTER TABLE agent_ledger ADD CONSTRAINT agent_ledger_type_check CHECK (type IN
  ('commission','withdrawal','reversal','adjustment','sale_profit','sub_profit','profit_reversal','sub_fee'));
-- Exactly once: one profit credit per order and agent, one reversal per order and agent, one fee credit per payment.
CREATE UNIQUE INDEX IF NOT EXISTS agent_ledger_one_profit ON agent_ledger (order_id, agent_id, type) WHERE type IN ('sale_profit','sub_profit','profit_reversal');
CREATE UNIQUE INDEX IF NOT EXISTS agent_ledger_one_fee ON agent_ledger (fee_payment_id) WHERE type = 'sub_fee';
CREATE INDEX IF NOT EXISTS agent_ledger_agent_idx ON agent_ledger (agent_id, id DESC);

DROP TRIGGER IF EXISTS agent_ledger_immutable ON agent_ledger;
CREATE TRIGGER agent_ledger_immutable BEFORE UPDATE OR DELETE ON agent_ledger FOR EACH ROW EXECUTE FUNCTION dd_forbid_change();

-- No debit (withdrawal, adjustment) may take earnings below zero. Profit reversals are exempt: they must always
-- go through when a delivered sale is refunded, and admins are alerted if a balance goes negative.
CREATE OR REPLACE FUNCTION dd_agent_no_overdraft() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE bal BIGINT;
BEGIN
  IF NEW.amount_minor < 0 AND NEW.type <> 'profit_reversal' THEN
    PERFORM 1 FROM agents WHERE id = NEW.agent_id FOR NO KEY UPDATE;
    SELECT COALESCE(sum(amount_minor), 0) INTO bal FROM agent_ledger WHERE agent_id = NEW.agent_id;
    IF bal + NEW.amount_minor < 0 THEN
      RAISE EXCEPTION 'Insufficient agent balance' USING ERRCODE = 'check_violation', CONSTRAINT = 'agent_no_overdraft';
    END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS agent_ledger_no_overdraft ON agent_ledger;
CREATE TRIGGER agent_ledger_no_overdraft BEFORE INSERT ON agent_ledger FOR EACH ROW EXECUTE FUNCTION dd_agent_no_overdraft();

-- ---------- Withdrawals: Mobile Money network and account name ----------
ALTER TABLE agent_withdrawals ADD COLUMN IF NOT EXISTS momo_network TEXT;
ALTER TABLE agent_withdrawals ADD COLUMN IF NOT EXISTS momo_name TEXT;

-- ---------- Settings ----------
-- Existing values win over the new defaults. The programme is switched on with admin approval and a free plan.
UPDATE settings SET value = '{"plan":"free","fee_minor":0,"auto_approve":false,"default_discount_bps":500}'::jsonb || value || '{"enabled":true}'::jsonb WHERE key = 'agents';
INSERT INTO settings (key, value) VALUES ('agents', '{"enabled":true,"default_commission_bps":0,"min_withdrawal_minor":2000,"plan":"free","fee_minor":0,"auto_approve":false,"default_discount_bps":500}')
ON CONFLICT (key) DO NOTHING;
