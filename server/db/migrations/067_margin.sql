-- Minimum profit: the owner sets the least he accepts, and a bundle below it is flagged and can be stopped until he decides.
ALTER TABLE products ADD COLUMN IF NOT EXISTS min_profit_minor BIGINT CHECK (min_profit_minor IS NULL OR min_profit_minor >= 0);
ALTER TABLE products ADD COLUMN IF NOT EXISTS margin_hold BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE products ADD COLUMN IF NOT EXISTS margin_told_cost BIGINT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS margin_ok_cost BIGINT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS margin_ok_price BIGINT;
INSERT INTO settings (key, value) VALUES ('margin', '{"enabled":true,"min_minor":0,"min_bps":0,"fee_bps":195,"stop_sales":true,"auto_raise":false,"auto_max_minor":100}') ON CONFLICT (key) DO NOTHING;
INSERT INTO settings (key, value) VALUES ('live_page', '{"enabled":true}') ON CONFLICT (key) DO NOTHING;
