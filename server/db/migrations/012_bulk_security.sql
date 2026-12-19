-- Stage 5: bulk orders, account lockout, known admin devices. Additive only.

CREATE TABLE IF NOT EXISTS bulk_batches (
  id                BIGSERIAL PRIMARY KEY,
  reference         TEXT NOT NULL UNIQUE,
  idempotency_key   TEXT NOT NULL UNIQUE,
  user_id           BIGINT NOT NULL REFERENCES users(id),
  lines             JSONB NOT NULL,
  total_minor       BIGINT NOT NULL CHECK (total_minor > 0),
  pay_method        TEXT NOT NULL CHECK (pay_method IN ('wallet','mobile_money','card')),
  network_override  TEXT,
  status            TEXT NOT NULL DEFAULT 'awaiting_payment' CHECK (status IN ('awaiting_payment','placed','failed')),
  deposit_reference TEXT UNIQUE,
  order_refs        TEXT[],
  error             TEXT,
  placed_at         TIMESTAMPTZ,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS bulk_batches_user_idx ON bulk_batches (user_id, created_at DESC);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS bulk_batch_id BIGINT REFERENCES bulk_batches(id);

-- Account lockout with back-off: consecutive wrong passwords lock the account for a while.
ALTER TABLE users ADD COLUMN IF NOT EXISTS failed_logins INT NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS locked_until TIMESTAMPTZ;

-- Devices staff have signed in from, so the owner is alerted about a new one.
CREATE TABLE IF NOT EXISTS known_devices (
  id          BIGSERIAL PRIMARY KEY,
  user_id     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_hash TEXT NOT NULL,
  label       TEXT,
  ip          TEXT,
  first_seen  TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen   TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, device_hash)
);
