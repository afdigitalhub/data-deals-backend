-- Stage 11: membership card. Personal payment code, saved Mobile Money numbers, tier and leaderboard settings.
ALTER TABLE users ADD COLUMN IF NOT EXISTS payment_code TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS users_payment_code_uq ON users (payment_code) WHERE payment_code IS NOT NULL;

CREATE TABLE IF NOT EXISTS user_momo_numbers (
  id          BIGSERIAL PRIMARY KEY,
  user_id     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  network     TEXT NOT NULL CHECK (network IN ('MTN','TELECEL','AT')),
  number      TEXT NOT NULL,
  label       TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, number)
);

-- Delivered spend per user is read for tiers and rank.
CREATE INDEX IF NOT EXISTS orders_user_delivered_idx ON orders (user_id, delivered_at) WHERE status = 'successful' AND user_id IS NOT NULL;

UPDATE settings SET value = value
  || jsonb_build_object('tiers', COALESCE(value->'tiers', '{"window_days":90,"silver_minor":20000,"gold_minor":100000,"platinum_minor":300000}'::jsonb))
  WHERE key = 'rewards';
UPDATE settings SET value = jsonb_set(value, '{leaderboard,min_qualify_minor}', COALESCE(value->'leaderboard'->'min_qualify_minor', '0'::jsonb))
  WHERE key = 'rewards' AND value ? 'leaderboard';
