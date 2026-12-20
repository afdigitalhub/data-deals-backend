-- Yellow and green identity: move the stored brand colours, but only if the owner has not chosen their own.
UPDATE settings SET value = jsonb_set(jsonb_set(value, '{primary}', '"#0D4F38"'), '{accent}', '"#FFC800"')
WHERE key = 'brand' AND value->>'primary' IN ('#101114', '#0A3D2C') AND value->>'accent' IN ('#FFD400', '#E0B040');
