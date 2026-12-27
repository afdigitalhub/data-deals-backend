-- The site's blue is a little deeper and calmer. Only where the owner still has the first blue; a colour he chose himself stays.
UPDATE settings SET value = jsonb_set(value, '{primary}', '"#1C3B8C"') WHERE key = 'brand' AND upper(value->>'primary') = '#1B3DD6';
