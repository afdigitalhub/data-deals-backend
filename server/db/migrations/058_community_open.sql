-- The owner can open or close the community, and it starts with a welcome post.
INSERT INTO settings (key, value) VALUES ('community', '{"enabled":true}'::jsonb) ON CONFLICT (key) DO NOTHING;
INSERT INTO community_posts (user_id, kind, title, body, pinned)
  SELECT id, 'announcement', 'Welcome to our agent community', E'This is our place to help each other sell more.\n\nAsk a question when you are stuck. Share what brings you customers. Suggest what we should add to the website, and vote for the ideas you like.\n\nPlease be kind, and never post a customer''s phone number or payment details here.', true
  FROM users WHERE role = 'owner' AND status = 'active' AND NOT EXISTS (SELECT 1 FROM community_posts) ORDER BY id LIMIT 1;
