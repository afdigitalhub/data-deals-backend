-- Emergency control, automatic supplier switching, supplier price and balance alerts, automatic refunds, and two-step login for every owner and admin.
ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS low_told_at TIMESTAMPTZ;
CREATE TABLE IF NOT EXISTS supplier_prices (supplier_id INT NOT NULL REFERENCES suppliers(id) ON DELETE CASCADE, network_code TEXT NOT NULL, gb NUMERIC(10,3) NOT NULL, price_minor BIGINT NOT NULL,
  previous_minor BIGINT, changed_at TIMESTAMPTZ, seen_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (supplier_id, network_code, gb));
INSERT INTO settings (key, value) VALUES ('guard', '{"lockdown":false,"lockdown_at":null,"pay_momo":true,"pay_card":true,"pay_wallet":true,"confirm_number":true,"low_balance_minor":20000,"price_alerts":true,"auto_refund_failed":true,"auto_refund_after_minutes":60}') ON CONFLICT (key) DO NOTHING;
-- A website that already has an owner now asks every owner and admin for two-step login. The setup screen opens by itself at the next sign-in.
UPDATE settings SET value = jsonb_set(value, '{require_staff_2fa}', 'true') WHERE key = 'security' AND EXISTS (SELECT 1 FROM users WHERE role = 'owner');
