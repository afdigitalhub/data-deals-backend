-- Price lock plans and pay later. Both move money only through the wallet ledger, each movement once.
ALTER TABLE wallet_ledger DROP CONSTRAINT IF EXISTS wallet_ledger_type_check;
ALTER TABLE wallet_ledger ADD CONSTRAINT wallet_ledger_type_check CHECK (type IN ('deposit','purchase','refund','adjustment','agent_fee','reward','reward_reversal','plan','plan_refund','credit','credit_repay'));
ALTER TABLE wallet_ledger DROP CONSTRAINT IF EXISTS wallet_ledger_sign;
ALTER TABLE wallet_ledger ADD CONSTRAINT wallet_ledger_sign CHECK (
  (type = 'deposit' AND amount_minor > 0 AND deposit_id IS NOT NULL) OR
  (type = 'purchase' AND amount_minor < 0 AND (order_id IS NOT NULL OR service_order_id IS NOT NULL)) OR
  (type = 'refund' AND amount_minor > 0 AND (order_id IS NOT NULL OR service_order_id IS NOT NULL)) OR
  (type = 'adjustment' AND note IS NOT NULL AND created_by IS NOT NULL) OR
  (type = 'agent_fee' AND amount_minor < 0 AND fee_payment_id IS NOT NULL) OR
  (type IN ('reward','plan_refund','credit') AND amount_minor > 0 AND reward_ref IS NOT NULL) OR
  (type IN ('reward_reversal','plan','credit_repay') AND amount_minor < 0 AND reward_ref IS NOT NULL));

CREATE TABLE IF NOT EXISTS price_plans (
  id BIGSERIAL PRIMARY KEY, name TEXT NOT NULL, days INT NOT NULL CHECK (days BETWEEN 7 AND 366), fee_minor BIGINT NOT NULL CHECK (fee_minor > 0), max_orders INT NOT NULL CHECK (max_orders BETWEEN 1 AND 1000),
  prices JSONB NOT NULL, is_active BOOLEAN NOT NULL DEFAULT false, created_by BIGINT REFERENCES users(id), created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS price_subs (
  id BIGSERIAL PRIMARY KEY, user_id BIGINT NOT NULL REFERENCES users(id), plan_id BIGINT NOT NULL REFERENCES price_plans(id), name TEXT NOT NULL, days INT NOT NULL, fee_minor BIGINT NOT NULL, max_orders INT NOT NULL, prices JSONB NOT NULL,
  starts_at TIMESTAMPTZ NOT NULL, ends_at TIMESTAMPTZ NOT NULL, status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','cancelled')), refund_minor BIGINT, cancelled_at TIMESTAMPTZ, pay_ref TEXT NOT NULL UNIQUE, created_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS price_subs_user_idx ON price_subs (user_id, ends_at DESC);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS price_sub_id BIGINT REFERENCES price_subs(id);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS price_lock_minor BIGINT NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS orders_price_sub_idx ON orders (price_sub_id) WHERE price_sub_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS credit_accounts (
  user_id BIGINT PRIMARY KEY REFERENCES users(id), limit_minor BIGINT NOT NULL CHECK (limit_minor >= 0), days INT NOT NULL CHECK (days BETWEEN 1 AND 60), status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','stopped')),
  note TEXT, reminded_on DATE, late_told BOOLEAN NOT NULL DEFAULT false, created_by BIGINT REFERENCES users(id), created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS credit_ledger (
  id BIGSERIAL PRIMARY KEY, user_id BIGINT NOT NULL REFERENCES credit_accounts(user_id), type TEXT NOT NULL CHECK (type IN ('use','repay','back','lost')), amount_minor BIGINT NOT NULL CHECK (amount_minor <> 0), order_id BIGINT REFERENCES orders(id), due_at TIMESTAMPTZ,
  ref TEXT NOT NULL UNIQUE, note TEXT NOT NULL, created_by BIGINT REFERENCES users(id), created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT credit_sign CHECK ((type = 'use' AND amount_minor > 0 AND due_at IS NOT NULL AND order_id IS NOT NULL) OR (type <> 'use' AND amount_minor < 0)));
CREATE INDEX IF NOT EXISTS credit_ledger_user_idx ON credit_ledger (user_id, id);
DROP TRIGGER IF EXISTS credit_ledger_immutable ON credit_ledger;
CREATE TRIGGER credit_ledger_immutable BEFORE UPDATE OR DELETE ON credit_ledger FOR EACH ROW EXECUTE FUNCTION dd_forbid_change();
-- What a Mobile Money payment into the wallet is for, so it is finished by itself once Paystack confirms it.
CREATE TABLE IF NOT EXISTS deposit_goals (deposit_reference TEXT PRIMARY KEY, user_id BIGINT NOT NULL REFERENCES users(id), kind TEXT NOT NULL CHECK (kind IN ('plan','credit')), data JSONB NOT NULL, done_at TIMESTAMPTZ, result TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now());
-- Pay later stays off until the owner has checked the Bank of Ghana rules and switches it on himself.
INSERT INTO settings (key, value) VALUES ('pay_later', '{"enabled":false,"days":7,"checked_rules":false}') ON CONFLICT (key) DO NOTHING;
