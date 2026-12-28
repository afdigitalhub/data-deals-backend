-- Refer friends, get free data: every N new friends who buy win the person who invited them one free bundle.
CREATE TABLE IF NOT EXISTS referral_gifts (
  id           BIGSERIAL PRIMARY KEY,
  user_id      BIGINT NOT NULL REFERENCES users(id),
  network_code TEXT NOT NULL,
  data_mb      INTEGER NOT NULL CHECK (data_mb > 0),
  friends      INTEGER NOT NULL CHECK (friends > 0),
  free_code_id BIGINT UNIQUE REFERENCES free_codes(id),   -- made when the winner claims, so a network on a break never spoils a gift
  expires_at   TIMESTAMPTZ NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS referral_gifts_user_idx ON referral_gifts (user_id);
ALTER TABLE referrals ADD COLUMN IF NOT EXISTS gift_id BIGINT REFERENCES referral_gifts(id);  -- a friend counts towards one gift only
UPDATE settings SET value = jsonb_set(value, '{referral,gift}', '{"enabled":true,"friends":5,"data_mb":4096,"network":"MTN","min_order_minor":1000,"valid_days":60}'::jsonb)
  WHERE key = 'rewards' AND value ? 'referral' AND NOT (value->'referral' ? 'gift');
