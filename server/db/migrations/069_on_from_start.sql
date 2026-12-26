-- Both are on from the first day, also before the first owner has joined: two-step login for the team, and referral bonuses paid only from the bonus wallet.
UPDATE settings SET value = jsonb_set(value, '{require_staff_2fa}', 'true') WHERE key = 'security';
UPDATE settings SET value = jsonb_set(value, '{enabled}', 'true') WHERE key = 'bonus';
