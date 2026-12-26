-- Referral bonus wallet: the owner sets money aside, and every referral reward comes out of it, never out of the profit.
CREATE TABLE IF NOT EXISTS bonus_ledger (
  id BIGSERIAL PRIMARY KEY,
  type TEXT NOT NULL CHECK (type IN ('add','take','reward','give_back')),
  amount_minor BIGINT NOT NULL CHECK (amount_minor <> 0),
  ref TEXT NOT NULL UNIQUE,
  user_id BIGINT REFERENCES users(id),
  note TEXT NOT NULL,
  created_by BIGINT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT bonus_ledger_sign CHECK ((type IN ('add','give_back') AND amount_minor > 0) OR (type IN ('take','reward') AND amount_minor < 0))
);
CREATE INDEX IF NOT EXISTS bonus_ledger_time_idx ON bonus_ledger (created_at DESC);
DROP TRIGGER IF EXISTS bonus_ledger_immutable ON bonus_ledger;
CREATE TRIGGER bonus_ledger_immutable BEFORE UPDATE OR DELETE ON bonus_ledger FOR EACH ROW EXECUTE FUNCTION dd_forbid_change();
ALTER TABLE referral_commissions ADD COLUMN IF NOT EXISTS wait_funds BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE referrals ADD COLUMN IF NOT EXISTS bonus_wait_minor BIGINT;
ALTER TABLE invite_rewards DROP CONSTRAINT IF EXISTS invite_rewards_status_check;
ALTER TABLE invite_rewards ADD CONSTRAINT invite_rewards_status_check CHECK (status IN ('waiting','available','reserved','used','void'));
INSERT INTO settings (key, value) SELECT 'bonus', jsonb_build_object('enabled', EXISTS (SELECT 1 FROM users WHERE role = 'owner'), 'low_minor', 2000) ON CONFLICT (key) DO NOTHING;
