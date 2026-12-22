-- Out-of-stock flag: the bundle stays visible (greyed out) but cannot be bought.
ALTER TABLE products ADD COLUMN IF NOT EXISTS sold_out BOOLEAN NOT NULL DEFAULT false;

-- Suppliers currently have none of these: Telecel 5GB, 8GB, 12GB, 100GB and MTN 100GB.
UPDATE products SET sold_out = true, status = CASE WHEN status = 'paused' THEN 'live' ELSE status END
 WHERE kind = 'data' AND ((network_code = 'TELECEL' AND data_mb IN (5120, 8192, 12288, 102400)) OR (network_code = 'MTN' AND data_mb = 102400));

-- Payout receipt: the admin taps one button after paying; the agent gets an app notification and a text message.
ALTER TABLE agent_withdrawals ADD COLUMN IF NOT EXISTS receipt_sent_at TIMESTAMPTZ;
ALTER TABLE agent_withdrawals ADD COLUMN IF NOT EXISTS receipt_sms TEXT;
