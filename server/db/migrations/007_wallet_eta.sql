-- Customer wallet (deposits via Paystack, pay for bundles from the balance, refunds back to the wallet),
-- estimated delivery time setting. Additive only: nothing existing is changed or removed.

-- How an order was paid. Existing orders were all paid through Paystack.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_source TEXT NOT NULL DEFAULT 'paystack';
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'orders_payment_source_check') THEN
    ALTER TABLE orders ADD CONSTRAINT orders_payment_source_check CHECK (payment_source IN ('paystack','wallet'));
  END IF;
END $$;

-- Wallet top-ups paid through Paystack. One row per payment attempt; the provider reference starts with "WD".
CREATE TABLE IF NOT EXISTS wallet_deposits (
  id                  BIGSERIAL PRIMARY KEY,
  reference           TEXT NOT NULL UNIQUE,
  user_id             BIGINT NOT NULL REFERENCES users(id),
  provider            TEXT NOT NULL,
  amount_minor        BIGINT NOT NULL CHECK (amount_minor > 0),
  currency            CHAR(3) NOT NULL DEFAULT 'GHS',
  status              TEXT NOT NULL DEFAULT 'initialized' CHECK (status IN ('initialized','success','failed','abandoned','needs_review')),
  authorization_url   TEXT,
  access_code         TEXT,
  channel             TEXT,
  gateway_response    TEXT,
  provider_fees_minor BIGINT,
  is_test             BOOLEAN NOT NULL DEFAULT false,
  client_ip           TEXT,
  verified_at         TIMESTAMPTZ,
  paid_at             TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS wallet_deposits_user_idx ON wallet_deposits (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS wallet_deposits_open_idx ON wallet_deposits (status, created_at) WHERE status = 'initialized';

-- Append-only money ledger per customer. Balance = sum(amount_minor). Credits are positive, debits negative.
CREATE TABLE IF NOT EXISTS wallet_ledger (
  id            BIGSERIAL PRIMARY KEY,
  user_id       BIGINT NOT NULL REFERENCES users(id),
  type          TEXT NOT NULL CHECK (type IN ('deposit','purchase','refund','adjustment')),
  amount_minor  BIGINT NOT NULL CHECK (amount_minor <> 0),
  order_id      BIGINT REFERENCES orders(id),
  deposit_id    BIGINT REFERENCES wallet_deposits(id),
  note          TEXT,
  created_by    BIGINT REFERENCES users(id),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT wallet_ledger_sign CHECK (
    (type = 'deposit' AND amount_minor > 0 AND deposit_id IS NOT NULL) OR
    (type = 'purchase' AND amount_minor < 0 AND order_id IS NOT NULL) OR
    (type = 'refund' AND amount_minor > 0 AND order_id IS NOT NULL) OR
    (type = 'adjustment' AND note IS NOT NULL AND created_by IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS wallet_ledger_user_idx ON wallet_ledger (user_id, id DESC);
-- Exactly-once rules: a deposit is credited once, an order is paid once and refunded once.
CREATE UNIQUE INDEX IF NOT EXISTS wallet_ledger_one_deposit ON wallet_ledger (deposit_id) WHERE type = 'deposit';
CREATE UNIQUE INDEX IF NOT EXISTS wallet_ledger_one_purchase ON wallet_ledger (order_id) WHERE type = 'purchase';
CREATE UNIQUE INDEX IF NOT EXISTS wallet_ledger_one_refund ON wallet_ledger (order_id) WHERE type = 'refund';

-- Ledger rows can never be edited or deleted.
DROP TRIGGER IF EXISTS wallet_ledger_immutable ON wallet_ledger;
CREATE TRIGGER wallet_ledger_immutable BEFORE UPDATE OR DELETE ON wallet_ledger FOR EACH ROW EXECUTE FUNCTION dd_forbid_change();

-- Last line of defence: a debit locks the customer's row and is refused if it would take the balance below zero.
CREATE OR REPLACE FUNCTION dd_wallet_no_overdraft() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE bal BIGINT;
BEGIN
  IF NEW.amount_minor < 0 THEN
    PERFORM 1 FROM users WHERE id = NEW.user_id FOR NO KEY UPDATE;
    SELECT COALESCE(sum(amount_minor), 0) INTO bal FROM wallet_ledger WHERE user_id = NEW.user_id;
    IF bal + NEW.amount_minor < 0 THEN
      RAISE EXCEPTION 'Insufficient wallet balance' USING ERRCODE = 'check_violation', CONSTRAINT = 'wallet_no_overdraft';
    END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS wallet_ledger_no_overdraft ON wallet_ledger;
CREATE TRIGGER wallet_ledger_no_overdraft BEFORE INSERT ON wallet_ledger FOR EACH ROW EXECUTE FUNCTION dd_wallet_no_overdraft();

INSERT INTO settings (key, value) VALUES
  ('wallet', '{"enabled":true,"min_deposit_minor":100,"max_deposit_minor":500000}'),
  ('eta', '{"enabled":true,"use_recent":true,"minutes":{"MTN":15,"AT":5,"TELECEL":10}}')
ON CONFLICT (key) DO NOTHING;
