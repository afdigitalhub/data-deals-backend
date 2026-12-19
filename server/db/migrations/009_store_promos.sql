-- Promo codes an agent (or sub-agent) offers on their own store. The discount comes out of the agent's own
-- profit, so a store can never sell below the agent's cost. Additive only.
CREATE TABLE IF NOT EXISTS store_promos (
  id           BIGSERIAL PRIMARY KEY,
  agent_id     BIGINT NOT NULL REFERENCES agents(id),
  code         TEXT NOT NULL CHECK (code ~ '^[A-Z0-9]{3,20}$'),
  kind         TEXT NOT NULL CHECK (kind IN ('percent','fixed')),
  value        BIGINT NOT NULL CHECK (value > 0),          -- percent: basis points (500 = 5%); fixed: pesewas
  max_uses     INT CHECK (max_uses IS NULL OR max_uses > 0),
  expires_at   TIMESTAMPTZ,
  active       BOOLEAN NOT NULL DEFAULT true,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT store_promos_percent_max CHECK (kind <> 'percent' OR value <= 10000)
);
CREATE UNIQUE INDEX IF NOT EXISTS store_promos_code_uq ON store_promos (agent_id, code);

ALTER TABLE orders ADD COLUMN IF NOT EXISTS promo_id BIGINT REFERENCES store_promos(id);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS discount_minor BIGINT NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS orders_promo_idx ON orders (promo_id) WHERE promo_id IS NOT NULL;

-- The weekly agents leaderboard can be switched off by the admin.
UPDATE settings SET value = '{"leaderboard_enabled":true}'::jsonb || value WHERE key = 'agents';
