-- Stage 6: Spin & win after payment, for guests too, on the main site and every store. Additive only.

-- A spin now belongs to a paid order (and to an account only when the buyer was logged in).
ALTER TABLE spins ALTER COLUMN user_id DROP NOT NULL;
ALTER TABLE spins ADD COLUMN IF NOT EXISTS phone TEXT;
ALTER TABLE spins ADD COLUMN IF NOT EXISTS agent_id BIGINT REFERENCES agents(id);
ALTER TABLE spins ADD COLUMN IF NOT EXISTS agent_covered_minor BIGINT NOT NULL DEFAULT 0;
ALTER TABLE spins ADD COLUMN IF NOT EXISTS charge_method TEXT CHECK (charge_method IS NULL OR charge_method IN ('profit','ledger'));
ALTER TABLE spins ADD CONSTRAINT spins_owner_check CHECK (user_id IS NOT NULL OR (order_id IS NOT NULL AND phone IS NOT NULL));

-- Cash prizes for guests: a credit tied to the buyer's phone, used automatically at their next checkout anywhere.
CREATE TABLE IF NOT EXISTS phone_credits (
  id              BIGSERIAL PRIMARY KEY,
  phone           TEXT NOT NULL,
  amount_minor    BIGINT NOT NULL CHECK (amount_minor > 0),
  source          TEXT NOT NULL DEFAULT 'spin' CHECK (source IN ('spin')),
  spin_id         BIGINT UNIQUE REFERENCES spins(id),
  source_order_id BIGINT REFERENCES orders(id),
  status          TEXT NOT NULL DEFAULT 'available' CHECK (status IN ('available','reserved','used','void','expired')),
  expires_at      TIMESTAMPTZ NOT NULL,
  used_order_id   BIGINT REFERENCES orders(id),
  used_at         TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS phone_credits_phone_idx ON phone_credits (phone) WHERE status = 'available';
CREATE INDEX IF NOT EXISTS phone_credits_used_idx ON phone_credits (used_order_id) WHERE used_order_id IS NOT NULL;

ALTER TABLE orders ADD COLUMN IF NOT EXISTS phone_credit_id BIGINT REFERENCES phone_credits(id);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS phone_credit_minor BIGINT NOT NULL DEFAULT 0;

-- Spin codes for guests are tied to the buyer's phone.
ALTER TABLE promo_codes ADD COLUMN IF NOT EXISTS personal_phone TEXT;
ALTER TABLE promo_codes ADD COLUMN IF NOT EXISTS spin_id BIGINT REFERENCES spins(id);

-- Agents can switch spins off for their own store.
ALTER TABLE agents ADD COLUMN IF NOT EXISTS spin_enabled BOOLEAN NOT NULL DEFAULT true;

-- Store owners can be charged for spin prizes won on their store (admin switch, off by default).
ALTER TABLE agent_ledger ADD COLUMN IF NOT EXISTS ref TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS agent_ledger_ref_uq ON agent_ledger (ref) WHERE ref IS NOT NULL;
ALTER TABLE agent_ledger DROP CONSTRAINT IF EXISTS agent_ledger_type_check;
ALTER TABLE agent_ledger ADD CONSTRAINT agent_ledger_type_check CHECK (type IN
  ('commission','withdrawal','reversal','adjustment','sale_profit','sub_profit','profit_reversal','sub_fee','spin_charge'));

-- New spin settings (defaults: platform pays on stores, guest prizes last 30 days).
UPDATE settings SET value = jsonb_set(jsonb_set(value, '{spin,charge_store}', COALESCE(value->'spin'->'charge_store', 'false'::jsonb)),
  '{spin,guest_prize_days}', COALESCE(value->'spin'->'guest_prize_days', '30'::jsonb)) WHERE key = 'rewards';
