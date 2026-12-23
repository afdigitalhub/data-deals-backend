ALTER TABLE orders ADD COLUMN IF NOT EXISTS unpaid_alerted_at TIMESTAMPTZ;
-- Orders that were already waiting for payment before this feature existed are not alerted about.
UPDATE orders SET unpaid_alerted_at = now() WHERE status = 'pending_payment' AND unpaid_alerted_at IS NULL;
