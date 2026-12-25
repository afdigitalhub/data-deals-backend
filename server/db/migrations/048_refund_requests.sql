-- Customer refund requests (MoMo number and name to pay back) and the admin's "under investigation" mark.
ALTER TABLE refunds ADD COLUMN IF NOT EXISTS payout_momo TEXT;
ALTER TABLE refunds ADD COLUMN IF NOT EXISTS payout_name TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS investigating_at TIMESTAMPTZ;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS investigation_note TEXT;
