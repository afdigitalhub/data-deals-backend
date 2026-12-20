-- Move the site to the yellow / near-black / white identity, but only where the owner still has the old green defaults.
UPDATE settings SET value = jsonb_set(jsonb_set(value, '{primary}', '"#101114"'), '{accent}', '"#FFD400"')
WHERE key = 'brand' AND value->>'primary' = '#0A3D2C' AND value->>'accent' = '#E0B040';
