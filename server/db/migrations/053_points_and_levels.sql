-- Loyalty points, a reward every N delivered orders, and agent levels (Standard, VIP, Super).
CREATE TABLE IF NOT EXISTS points_ledger (
  id         BIGSERIAL PRIMARY KEY,
  user_id    BIGINT NOT NULL REFERENCES users(id),
  type       TEXT NOT NULL CHECK (type IN ('earn','convert','reversal')),
  points     INT NOT NULL CHECK ((type = 'earn' AND points > 0) OR (type <> 'earn' AND points < 0)),
  order_id   BIGINT REFERENCES orders(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS points_ledger_user_idx ON points_ledger (user_id, id DESC);
CREATE UNIQUE INDEX IF NOT EXISTS points_ledger_once ON points_ledger (order_id, type) WHERE order_id IS NOT NULL;

ALTER TABLE agents ADD COLUMN IF NOT EXISTS level TEXT NOT NULL DEFAULT 'standard';
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'agents_level_check') THEN
    ALTER TABLE agents ADD CONSTRAINT agents_level_check CHECK (level IN ('standard','vip','super'));
  END IF;
END $$;

-- 1 point for every GHS 1 spent, 100 points = GHS 0.50, and GHS 5 after every 50 delivered orders.
UPDATE settings SET value = value || '{"points":{"enabled":true,"per_cedi":1,"block_points":100,"block_minor":50},"milestone":{"enabled":true,"every":50,"amount_minor":500}}'::jsonb WHERE key = 'rewards';
-- Extra percent off the agent price for each level.
UPDATE settings SET value = value || '{"level_vip_bps":100,"level_super_bps":200}'::jsonb WHERE key = 'agents';
