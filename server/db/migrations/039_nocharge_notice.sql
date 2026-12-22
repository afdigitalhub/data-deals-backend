-- "No extra charges" reassurance on checkout and store pages. On by default; the admin can switch it off.
INSERT INTO settings (key, value) VALUES
  ('nocharge', '{"enabled":true,"message":"No extra charges. You pay exactly the price shown."}')
ON CONFLICT (key) DO NOTHING;
