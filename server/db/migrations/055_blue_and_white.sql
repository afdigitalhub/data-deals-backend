-- Blue and white: the second brand colour is a pale blue instead of gold (only if it was never changed by hand).
UPDATE settings SET value = jsonb_set(value, '{accent}', '"#BFD0FF"') WHERE key = 'brand' AND upper(value->>'accent') = '#F5B800';
