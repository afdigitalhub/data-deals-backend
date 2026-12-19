-- Rewards: refer & earn, invite-a-friend credits, platform promo codes and claimable promos, spin & win,
-- customer leaderboard. Additive only.

-- ---------- Referrals ----------
ALTER TABLE users ADD COLUMN IF NOT EXISTS referral_code TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS reward_choice TEXT NOT NULL DEFAULT 'commission';
ALTER TABLE users ADD COLUMN IF NOT EXISTS free_store_used_at TIMESTAMPTZ;
CREATE UNIQUE INDEX IF NOT EXISTS users_referral_code_uq ON users (referral_code) WHERE referral_code IS NOT NULL;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'users_reward_choice_check') THEN
    ALTER TABLE users ADD CONSTRAINT users_reward_choice_check CHECK (reward_choice IN ('commission','discount'));
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS referrals (
  id                 BIGSERIAL PRIMARY KEY,
  referrer_user_id   BIGINT NOT NULL REFERENCES users(id),
  referred_user_id   BIGINT NOT NULL UNIQUE REFERENCES users(id),   -- a referred account counts once
  status             TEXT NOT NULL DEFAULT 'joined' CHECK (status IN ('joined','verified','blocked')),
  first_purchase_at  TIMESTAMPTZ,
  verified_at        TIMESTAMPTZ,
  flagged            BOOLEAN NOT NULL DEFAULT false,
  flag_note          TEXT,
  blocked_reason     TEXT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT referrals_not_self CHECK (referrer_user_id <> referred_user_id)
);
CREATE INDEX IF NOT EXISTS referrals_referrer_idx ON referrals (referrer_user_id);

CREATE TABLE IF NOT EXISTS referral_commissions (
  id               BIGSERIAL PRIMARY KEY,
  referral_id      BIGINT NOT NULL REFERENCES referrals(id),
  referrer_user_id BIGINT NOT NULL REFERENCES users(id),
  order_id         BIGINT NOT NULL UNIQUE REFERENCES orders(id),      -- exactly once per order
  amount_minor     BIGINT NOT NULL CHECK (amount_minor > 0),
  status           TEXT NOT NULL DEFAULT 'paid' CHECK (status IN ('held','paid','reversed')),
  paid_at          TIMESTAMPTZ,
  reversed_at      TIMESTAMPTZ,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS referral_commissions_referrer_idx ON referral_commissions (referrer_user_id, id DESC);

-- Wallet: rewards are credited to the wallet. reward_ref makes every reward credit / reversal exactly-once.
ALTER TABLE wallet_ledger ADD COLUMN IF NOT EXISTS reward_ref TEXT;
ALTER TABLE wallet_ledger DROP CONSTRAINT IF EXISTS wallet_ledger_type_check;
ALTER TABLE wallet_ledger ADD CONSTRAINT wallet_ledger_type_check CHECK (type IN ('deposit','purchase','refund','adjustment','agent_fee','reward','reward_reversal'));
ALTER TABLE wallet_ledger DROP CONSTRAINT IF EXISTS wallet_ledger_sign;
ALTER TABLE wallet_ledger ADD CONSTRAINT wallet_ledger_sign CHECK (
    (type = 'deposit' AND amount_minor > 0 AND deposit_id IS NOT NULL) OR
    (type = 'purchase' AND amount_minor < 0 AND order_id IS NOT NULL) OR
    (type = 'refund' AND amount_minor > 0 AND order_id IS NOT NULL) OR
    (type = 'adjustment' AND note IS NOT NULL AND created_by IS NOT NULL) OR
    (type = 'agent_fee' AND amount_minor < 0 AND fee_payment_id IS NOT NULL) OR
    (type = 'reward' AND amount_minor > 0 AND reward_ref IS NOT NULL) OR
    (type = 'reward_reversal' AND amount_minor < 0 AND reward_ref IS NOT NULL));
CREATE UNIQUE INDEX IF NOT EXISTS wallet_ledger_one_reward ON wallet_ledger (reward_ref) WHERE reward_ref IS NOT NULL;

-- ---------- Invite a friend ----------
CREATE TABLE IF NOT EXISTS invite_tokens (
  id          BIGSERIAL PRIMARY KEY,
  token       TEXT NOT NULL UNIQUE,
  phone       TEXT NOT NULL UNIQUE,               -- the sharer, identified by phone (works for guests)
  user_id     BIGINT REFERENCES users(id),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS invite_rewards (
  id                     BIGSERIAL PRIMARY KEY,
  token_id               BIGINT NOT NULL REFERENCES invite_tokens(id),
  sharer_phone           TEXT NOT NULL,
  new_buyer_phone        TEXT NOT NULL UNIQUE,     -- each new buyer triggers one reward only
  order_id               BIGINT NOT NULL UNIQUE REFERENCES orders(id),
  amount_minor           BIGINT NOT NULL CHECK (amount_minor > 0),
  agent_id               BIGINT REFERENCES agents(id),
  agent_covered_minor    BIGINT NOT NULL DEFAULT 0,
  platform_covered_minor BIGINT NOT NULL DEFAULT 0,
  status                 TEXT NOT NULL DEFAULT 'available' CHECK (status IN ('available','reserved','used','void')),
  used_order_id          BIGINT REFERENCES orders(id),
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  used_at                TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS invite_rewards_sharer_idx ON invite_rewards (sharer_phone, status);

-- ---------- Platform promo codes (admin, claimed and prize codes) ----------
CREATE TABLE IF NOT EXISTS promo_codes (
  id                    BIGSERIAL PRIMARY KEY,
  code                  TEXT NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9]{3,24}$'),
  kind                  TEXT NOT NULL CHECK (kind IN ('percent','fixed')),
  value                 BIGINT NOT NULL CHECK (value > 0),       -- percent: basis points; fixed: pesewas
  min_order_minor       BIGINT NOT NULL DEFAULT 0,
  max_uses              INT,
  max_per_customer      INT,
  expires_at            TIMESTAMPTZ,
  networks              TEXT[],
  product_ids           BIGINT[],
  min_delivered_orders  INT NOT NULL DEFAULT 0,
  personal_user_id      BIGINT REFERENCES users(id),             -- claimed / prize codes belong to one person
  source                TEXT NOT NULL DEFAULT 'admin' CHECK (source IN ('admin','claim','spin')),
  active                BOOLEAN NOT NULL DEFAULT true,
  note                  TEXT,
  created_by            BIGINT REFERENCES users(id),
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT promo_codes_percent_max CHECK (kind <> 'percent' OR value <= 10000)
);
CREATE UNIQUE INDEX IF NOT EXISTS promo_codes_one_claim ON promo_codes (personal_user_id) WHERE source = 'claim';
CREATE INDEX IF NOT EXISTS promo_codes_personal_idx ON promo_codes (personal_user_id) WHERE personal_user_id IS NOT NULL;

ALTER TABLE orders ADD COLUMN IF NOT EXISTS platform_promo_id BIGINT REFERENCES promo_codes(id);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS platform_discount_minor BIGINT NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS reward_discount_minor BIGINT NOT NULL DEFAULT 0;   -- "cheaper prices" referral reward
ALTER TABLE orders ADD COLUMN IF NOT EXISTS invite_credit_minor BIGINT NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS invite_token_id BIGINT REFERENCES invite_tokens(id);
CREATE INDEX IF NOT EXISTS orders_platform_promo_idx ON orders (platform_promo_id) WHERE platform_promo_id IS NOT NULL;

-- ---------- Spin & win ----------
CREATE TABLE IF NOT EXISTS spins (
  id           BIGSERIAL PRIMARY KEY,
  user_id      BIGINT NOT NULL REFERENCES users(id),
  source       TEXT NOT NULL CHECK (source IN ('order','daily')),
  order_id     BIGINT UNIQUE REFERENCES orders(id),               -- one spin per qualifying order
  day          DATE NOT NULL DEFAULT (now() AT TIME ZONE 'Africa/Accra')::date,
  prize_id     TEXT NOT NULL,
  prize_label  TEXT NOT NULL,
  prize_kind   TEXT NOT NULL CHECK (prize_kind IN ('wallet','percent_off','free_bundle','none')),
  cost_minor   BIGINT NOT NULL DEFAULT 0,                          -- counts towards the daily budget
  promo_code_id BIGINT REFERENCES promo_codes(id),
  capped       BOOLEAN NOT NULL DEFAULT false,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS spins_one_daily ON spins (user_id, day) WHERE source = 'daily';
CREATE INDEX IF NOT EXISTS spins_day_idx ON spins (day);
DROP TRIGGER IF EXISTS spins_immutable ON spins;
CREATE TRIGGER spins_immutable BEFORE UPDATE OR DELETE ON spins FOR EACH ROW EXECUTE FUNCTION dd_forbid_change();

-- ---------- Settings ----------
INSERT INTO settings (key, value) VALUES ('rewards', '{
  "referral": {"enabled": true, "commission_bps": 100, "commission_days": 30, "discount_min_referrals": 3, "discount_bps": 200, "free_store_total_minor": 15000, "free_store_min_buyers": 4},
  "invite": {"enabled": true, "amount_minor": 100},
  "promos": {"allow_stacking": false},
  "claim": {"enabled": true, "min_delivered_orders": 5, "kind": "fixed", "value": 200, "valid_days": 30},
  "spin": {"enabled": true, "mode": "per_order", "min_order_minor": 500, "max_per_day": 3, "daily_budget_minor": 5000,
           "prizes": [
             {"id": "c050", "label": "GHS 0.50 wallet credit", "kind": "wallet", "value": 50, "weight": 30},
             {"id": "c100", "label": "GHS 1.00 wallet credit", "kind": "wallet", "value": 100, "weight": 15},
             {"id": "c200", "label": "GHS 2.00 wallet credit", "kind": "wallet", "value": 200, "weight": 5},
             {"id": "p10",  "label": "10% off your next bundle", "kind": "percent_off", "value": 1000, "weight": 20},
             {"id": "gb1",  "label": "Free MTN 1GB", "kind": "free_bundle", "value": 0, "network": "MTN", "data_mb": 1024, "weight": 2},
             {"id": "none", "label": "Try again", "kind": "none", "value": 0, "weight": 28}
           ]},
  "leaderboard": {"enabled": true, "metric": "gb", "reward_note": null}
}') ON CONFLICT (key) DO NOTHING;
