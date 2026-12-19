-- Stage 8: spin every N orders, campaign codes claimed by phone, sub-agent controls, sub-agent fee split.
-- Additive only.

-- ---------- Campaign codes (shared by the admin outside the site, typed in "Claim a code") ----------
ALTER TABLE promo_codes ADD COLUMN IF NOT EXISTS campaign BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE promo_codes ADD COLUMN IF NOT EXISTS reward_kind TEXT CHECK (reward_kind IS NULL OR reward_kind IN ('amount','percent','bundle'));
ALTER TABLE promo_codes ADD COLUMN IF NOT EXISTS audience TEXT NOT NULL DEFAULT 'all' CHECK (audience IN ('all','customers','agents'));
ALTER TABLE promo_codes ADD COLUMN IF NOT EXISTS min_delivered_agent INT NOT NULL DEFAULT 0;
ALTER TABLE promo_codes ADD COLUMN IF NOT EXISTS max_claims INT;
ALTER TABLE promo_codes ADD COLUMN IF NOT EXISTS reward_days INT NOT NULL DEFAULT 30;

CREATE TABLE IF NOT EXISTS promo_claims (
  id          BIGSERIAL PRIMARY KEY,
  promo_id    BIGINT NOT NULL REFERENCES promo_codes(id),
  phone       TEXT NOT NULL,
  user_id     BIGINT REFERENCES users(id),
  role        TEXT NOT NULL CHECK (role IN ('customer','agent')),
  credit_id   BIGINT,
  ip          TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (promo_id, phone)
);
-- Wrong-code attempts, for the lock-out (5 wrong per number or per address per hour).
CREATE TABLE IF NOT EXISTS claim_attempts (
  id          BIGSERIAL PRIMARY KEY,
  phone       TEXT,
  ip          TEXT,
  ok          BOOLEAN NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS claim_attempts_phone_idx ON claim_attempts (phone, created_at DESC) WHERE NOT ok;
CREATE INDEX IF NOT EXISTS claim_attempts_ip_idx ON claim_attempts (ip, created_at DESC) WHERE NOT ok;

-- Phone rewards can now be an amount, a percent, or a free bundle, from a spin or a claimed code.
ALTER TABLE phone_credits ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'amount' CHECK (kind IN ('amount','percent','bundle'));
ALTER TABLE phone_credits ADD COLUMN IF NOT EXISTS value_bps INT;
ALTER TABLE phone_credits ADD COLUMN IF NOT EXISTS product_id BIGINT REFERENCES products(id);
ALTER TABLE phone_credits ADD COLUMN IF NOT EXISTS promo_id BIGINT REFERENCES promo_codes(id);
ALTER TABLE phone_credits ALTER COLUMN amount_minor DROP NOT NULL;
ALTER TABLE phone_credits DROP CONSTRAINT IF EXISTS phone_credits_amount_minor_check;
ALTER TABLE phone_credits ADD CONSTRAINT phone_credits_value_check CHECK (
  (kind = 'amount' AND amount_minor > 0) OR (kind = 'percent' AND value_bps BETWEEN 1 AND 10000) OR (kind = 'bundle' AND product_id IS NOT NULL));
ALTER TABLE phone_credits DROP CONSTRAINT IF EXISTS phone_credits_source_check;
ALTER TABLE phone_credits ADD CONSTRAINT phone_credits_source_check CHECK (source IN ('spin','claim'));

-- ---------- Sub-agent controls ----------
ALTER TABLE agents ADD COLUMN IF NOT EXISTS withdrawals_blocked BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE agents ADD COLUMN IF NOT EXISTS removed_at TIMESTAMPTZ;
ALTER TABLE agents ADD COLUMN IF NOT EXISTS removed_by BIGINT REFERENCES users(id);
-- One-time or monthly sub-agent fee, chosen by the recruiting agent.
ALTER TABLE agents ADD COLUMN IF NOT EXISTS recruit_plan TEXT NOT NULL DEFAULT 'one_time' CHECK (recruit_plan IN ('one_time','monthly'));
ALTER TABLE agents DROP CONSTRAINT IF EXISTS agents_plan_check;
ALTER TABLE agents ADD CONSTRAINT agents_plan_check CHECK (plan IN ('free','one_time','monthly','sub','sub_monthly'));
ALTER TABLE agent_fee_payments DROP CONSTRAINT IF EXISTS agent_fee_payments_kind_check;
ALTER TABLE agent_fee_payments ADD CONSTRAINT agent_fee_payments_kind_check CHECK (kind IN ('signup','renewal','sub_registration','sub_renewal'));
ALTER TABLE agent_fee_payments ADD COLUMN IF NOT EXISTS agent_share_minor BIGINT;
ALTER TABLE agent_fee_payments ADD COLUMN IF NOT EXISTS platform_share_minor BIGINT;

-- The platform's share of sub-agent fees: one row per fee payment, exactly once.
CREATE TABLE IF NOT EXISTS platform_ledger (
  id              BIGSERIAL PRIMARY KEY,
  type            TEXT NOT NULL CHECK (type IN ('sub_fee_share')),
  amount_minor    BIGINT NOT NULL,
  fee_payment_id  BIGINT UNIQUE REFERENCES agent_fee_payments(id),
  agent_id        BIGINT REFERENCES agents(id),
  note            TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
DROP TRIGGER IF EXISTS platform_ledger_immutable ON platform_ledger;
CREATE TRIGGER platform_ledger_immutable BEFORE UPDATE OR DELETE ON platform_ledger FOR EACH ROW EXECUTE FUNCTION dd_forbid_change();

-- ---------- Settings defaults ----------
UPDATE settings SET value = value
  || jsonb_build_object('sub_fee_min_minor', COALESCE(value->'sub_fee_min_minor', '1000'::jsonb))
  || jsonb_build_object('sub_fee_max_minor', COALESCE(value->'sub_fee_max_minor', '8000'::jsonb))
  || jsonb_build_object('sub_fee_platform_bps', COALESCE(value->'sub_fee_platform_bps', '3000'::jsonb))
  WHERE key = 'agents';
UPDATE settings SET value = jsonb_set(jsonb_set(jsonb_set(value,
    '{spin,customer_every}', COALESCE(value->'spin'->'customer_every', '1'::jsonb)),
    '{spin,agent_every}', COALESCE(value->'spin'->'agent_every', '1'::jsonb)),
    '{claim_button}', COALESCE(value->'claim_button', '{"enabled": true}'::jsonb))
  WHERE key = 'rewards';
-- Existing agents' sub-agent fees move into the allowed range (GHS 10 to GHS 80 by default).
UPDATE agents SET recruit_fee_minor = LEAST(GREATEST(recruit_fee_minor, 1000), 8000) WHERE parent_agent_id IS NULL;

-- ---------- Agent promo codes for their sub-agents ----------
-- 'customers': the store's customers (as before). 'subagents': the agent's sub-agents, when they buy at their own cost;
-- the discount comes out of the agent's own team profit on that sale.
ALTER TABLE store_promos ADD COLUMN IF NOT EXISTS audience TEXT NOT NULL DEFAULT 'customers';
DO $$ BEGIN
  ALTER TABLE store_promos ADD CONSTRAINT store_promos_audience_check CHECK (audience IN ('customers','subagents'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
