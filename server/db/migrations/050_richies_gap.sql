-- Richie's: two orders for the same number must be at least 5 minutes apart.
UPDATE settings SET value = value || '{"same_number_gap_minutes":5}'::jsonb WHERE key = 'limits';
