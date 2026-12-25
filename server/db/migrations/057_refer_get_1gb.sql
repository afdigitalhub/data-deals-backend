-- Refer a friend, get 1GB free: given once per new customer, when that customer's first order is delivered.
ALTER TABLE referrals ADD COLUMN IF NOT EXISTS join_bonus_at TIMESTAMPTZ;
ALTER TABLE referrals ADD COLUMN IF NOT EXISTS join_free_code_id BIGINT REFERENCES free_codes(id);
ALTER TABLE free_batches ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'manual';
UPDATE referrals SET join_bonus_at = created_at WHERE join_bonus_label IS NOT NULL AND join_bonus_at IS NULL;
UPDATE settings SET value = jsonb_set(value, '{referral,join_bonus}', '{"enabled":true,"kind":"free_bundle","amount_minor":100,"discount_bps":2000,"network":"MTN","data_mb":1024,"valid_days":30,"max_per_day":10,"when":"first_order","min_order_minor":0}'::jsonb)
  WHERE key = 'rewards' AND value ? 'referral' AND COALESCE((value #>> '{referral,join_bonus,enabled}')::boolean, false) = false;
-- The moving line: say it there too, and stop promising the spin, which is switched off.
UPDATE settings SET value = jsonb_set(value, '{items}', (SELECT jsonb_agg(CASE WHEN x = '"Spin and win after every order"'::jsonb THEN '"Refer a friend and get 1GB free"'::jsonb ELSE x END) FROM jsonb_array_elements(value->'items') x))
  WHERE key = 'marquee' AND value->'items' @> '["Spin and win after every order"]'::jsonb;
