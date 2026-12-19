-- Stage 9: owner command center. Last-seen per user, anonymous live visitors, and indexes for the summary and feed.

ALTER TABLE users ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ;
-- Start from the most recent session activity we already have.
UPDATE users u SET last_seen_at = s.seen FROM (SELECT user_id, max(last_seen_at) AS seen FROM sessions GROUP BY user_id) s
  WHERE s.user_id = u.id AND u.last_seen_at IS NULL;
CREATE INDEX IF NOT EXISTS users_last_seen_idx ON users (last_seen_at DESC NULLS LAST);

-- Anonymous visitors: a random id made in the browser, stored only as a hash. No IP, no user agent, no personal data.
CREATE TABLE IF NOT EXISTS site_visitors (
  vid_hash    TEXT PRIMARY KEY,
  first_seen  TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen   TIMESTAMPTZ NOT NULL DEFAULT now(),
  signed_in   BOOLEAN NOT NULL DEFAULT false
);
CREATE INDEX IF NOT EXISTS site_visitors_seen_idx ON site_visitors (last_seen DESC);

-- Summary and live feed: every query reads a time window.
CREATE INDEX IF NOT EXISTS orders_paid_at_idx ON orders (paid_at DESC) WHERE paid_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS orders_delivered_at_idx ON orders (delivered_at DESC) WHERE delivered_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS orders_open_idx ON orders (status) WHERE status IN ('paid','queued','processing','needs_review');
CREATE INDEX IF NOT EXISTS order_events_failed_idx ON order_events (created_at DESC) WHERE to_status = 'failed';
CREATE INDEX IF NOT EXISTS wallet_deposits_paid_idx ON wallet_deposits (paid_at DESC) WHERE status = 'success';
CREATE INDEX IF NOT EXISTS wallet_ledger_reward_idx ON wallet_ledger (created_at DESC) WHERE type = 'reward';
CREATE INDEX IF NOT EXISTS refunds_created_idx ON refunds (created_at DESC);
CREATE INDEX IF NOT EXISTS agent_withdrawals_created_idx ON agent_withdrawals (created_at DESC);
CREATE INDEX IF NOT EXISTS agents_created_idx ON agents (created_at DESC);
CREATE INDEX IF NOT EXISTS agent_fee_payments_paid_idx ON agent_fee_payments (paid_at DESC) WHERE status = 'success';
CREATE INDEX IF NOT EXISTS promo_claims_created_idx ON promo_claims (created_at DESC);
CREATE INDEX IF NOT EXISTS spins_created_idx ON spins (created_at DESC);
