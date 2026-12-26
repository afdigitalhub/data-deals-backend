-- Cart: different bundles, networks and numbers, one payment. It uses the same safe batch as bulk orders.
ALTER TABLE bulk_batches ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'bulk' CHECK (kind IN ('bulk','cart','schedule'));
CREATE INDEX IF NOT EXISTS orders_batch_idx ON orders (bulk_batch_id) WHERE bulk_batch_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS orders_bundle_speed_idx ON orders (network_code, delivered_at DESC) WHERE status = 'successful' AND kind = 'data';
-- Every bundle shows how long it takes. Real deliveries are used as soon as there are five of that size.
UPDATE settings SET value = jsonb_set(value, '{enabled}', 'true') WHERE key = 'eta';
