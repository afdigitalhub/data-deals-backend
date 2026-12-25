-- Richie's: Spin & win and the leaderboards are not part of his shop. Referrals, promo codes and free codes stay.
UPDATE settings SET value = jsonb_set(value, '{spin,enabled}', 'false') WHERE key = 'rewards' AND value ? 'spin';
UPDATE settings SET value = jsonb_set(value, '{leaderboard,enabled}', 'false') WHERE key = 'rewards' AND value ? 'leaderboard';
UPDATE settings SET value = value || '{"leaderboard_enabled":false}'::jsonb WHERE key = 'agents';
