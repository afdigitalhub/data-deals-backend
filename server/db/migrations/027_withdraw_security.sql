-- Withdrawal protection: an optional PIN per user, plus one-time codes sent by email.
ALTER TABLE users ADD COLUMN IF NOT EXISTS withdraw_pin_hash TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS pin_failures INT NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS pin_locked_until TIMESTAMPTZ;
CREATE TABLE IF NOT EXISTS withdraw_codes (
  id         BIGSERIAL PRIMARY KEY,
  user_id    BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash  TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  attempts   INT NOT NULL DEFAULT 0,
  used       BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS withdraw_codes_user_idx ON withdraw_codes (user_id, id DESC);
