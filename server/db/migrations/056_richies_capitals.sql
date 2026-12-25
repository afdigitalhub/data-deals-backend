-- The owner wants the business name in capital letters everywhere it is shown.
UPDATE settings SET value = jsonb_set(value, '{name}', to_jsonb('RICHIE’S DATA CENTER'::text)) WHERE key = 'business' AND value->>'name' IN ('Richie’s Data Center', 'Richie''s Data Center');
UPDATE settings SET value = jsonb_set(value, '{short_name}', to_jsonb('RICHIE’S'::text)) WHERE key = 'brand' AND value->>'short_name' IN ('Richie’s', 'Richie''s');
