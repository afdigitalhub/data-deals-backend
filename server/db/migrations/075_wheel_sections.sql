-- The owner's wheel sections: 1GB, Try again, 1GB, 3GB, Try again, 2GB. The wheel stays on or off exactly as it was, and so does its daily budget.
-- About 2 spins in 100 win, so the prizes stay affordable; the owner can change every chance in Rewards. The old prizes are kept, in case he wants them back.
INSERT INTO settings (key, value) SELECT 'spin_prizes_before_075', value->'spin'->'prizes' FROM settings WHERE key = 'rewards' AND value->'spin' ? 'prizes' ON CONFLICT (key) DO NOTHING;
UPDATE settings SET value = jsonb_set(value, '{spin,prizes}', '[
  {"id":"gb1","label":"1GB","kind":"free_bundle","value":0,"network":"MTN","data_mb":1024,"weight":6},
  {"id":"none","label":"Try again","kind":"none","value":0,"weight":340},
  {"id":"gb1b","label":"1GB","kind":"free_bundle","value":0,"network":"MTN","data_mb":1024,"weight":4},
  {"id":"gb3","label":"3GB","kind":"free_bundle","value":0,"network":"MTN","data_mb":3072,"weight":1},
  {"id":"none2","label":"Try again","kind":"none","value":0,"weight":346},
  {"id":"gb2","label":"2GB","kind":"free_bundle","value":0,"network":"MTN","data_mb":2048,"weight":3}
]'::jsonb), updated_at = now() WHERE key = 'rewards' AND value ? 'spin';
