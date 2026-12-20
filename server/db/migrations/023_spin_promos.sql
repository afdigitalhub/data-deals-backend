CREATE TABLE IF NOT EXISTS spin_promos (
  id BIGSERIAL PRIMARY KEY,
  owner_agent_id BIGINT REFERENCES agents(id),
  created_by BIGINT NOT NULL REFERENCES users(id),
  budget_minor BIGINT NOT NULL CHECK (budget_minor > 0),
  spent_minor BIGINT NOT NULL DEFAULT 0,
  pay_from TEXT NOT NULL CHECK (pay_from IN ('wallet','profit','platform')),
  prizes JSONB NOT NULL,
  try_again_weight INT NOT NULL DEFAULT 50,
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  stopped_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS spin_promos_one_active ON spin_promos ((COALESCE(owner_agent_id, 0))) WHERE active;
ALTER TABLE spins ADD COLUMN IF NOT EXISTS promo_id BIGINT REFERENCES spin_promos(id);
ALTER TABLE spins ADD COLUMN IF NOT EXISTS free_code_id BIGINT REFERENCES free_codes(id);
