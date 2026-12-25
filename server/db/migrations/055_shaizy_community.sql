-- Shaizy, the site's own assistant: it answers from live orders and prices, and learns answers the owner teaches it.
ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS bot BOOLEAN NOT NULL DEFAULT false;
-- False once Shaizy has fully answered the last message, so the team is only called when a person is needed.
ALTER TABLE chat_conversations ADD COLUMN IF NOT EXISTS needs_team BOOLEAN NOT NULL DEFAULT true;
CREATE TABLE IF NOT EXISTS shaizy_answers (
  id          BIGSERIAL PRIMARY KEY,
  question    TEXT NOT NULL,
  answer      TEXT NOT NULL,
  uses        INT NOT NULL DEFAULT 0,
  created_by  BIGINT REFERENCES users(id),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS shaizy_questions (
  id          BIGSERIAL PRIMARY KEY,
  norm        TEXT NOT NULL UNIQUE,
  question    TEXT NOT NULL,
  times       INT NOT NULL DEFAULT 1,
  closed_at   TIMESTAMPTZ,
  last_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- What customers were last told about a network's speed, so the same news is never sent twice.
CREATE TABLE IF NOT EXISTS speed_news (
  network_code  TEXT PRIMARY KEY,
  told          TEXT NOT NULL CHECK (told IN ('fast','slow')),
  told_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO settings (key, value) VALUES ('shaizy', '{"enabled":true,"reply_in_chat":true,"speed_alerts":true}'::jsonb) ON CONFLICT (key) DO NOTHING;

-- Agent community: questions, suggestions and talk between agents and the team.
CREATE TABLE IF NOT EXISTS community_posts (
  id            BIGSERIAL PRIMARY KEY,
  user_id       BIGINT NOT NULL REFERENCES users(id),
  kind          TEXT NOT NULL CHECK (kind IN ('question','suggestion','discussion','announcement')),
  title         TEXT NOT NULL,
  body          TEXT NOT NULL,
  idea_status   TEXT CHECK (idea_status IN ('new','reviewing','planned','done','declined')),
  answer_id     BIGINT,
  pinned        BOOLEAN NOT NULL DEFAULT false,
  locked        BOOLEAN NOT NULL DEFAULT false,
  hidden_at     TIMESTAMPTZ,
  hidden_by     BIGINT REFERENCES users(id),
  last_activity_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS community_posts_feed_idx ON community_posts (pinned DESC, last_activity_at DESC) WHERE hidden_at IS NULL;
CREATE TABLE IF NOT EXISTS community_replies (
  id          BIGSERIAL PRIMARY KEY,
  post_id     BIGINT NOT NULL REFERENCES community_posts(id),
  user_id     BIGINT NOT NULL REFERENCES users(id),
  body        TEXT NOT NULL,
  hidden_at   TIMESTAMPTZ,
  hidden_by   BIGINT REFERENCES users(id),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS community_replies_post_idx ON community_replies (post_id, id);
CREATE TABLE IF NOT EXISTS community_votes (
  post_id     BIGINT NOT NULL REFERENCES community_posts(id),
  user_id     BIGINT NOT NULL REFERENCES users(id),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (post_id, user_id)
);
CREATE TABLE IF NOT EXISTS community_reports (
  id          BIGSERIAL PRIMARY KEY,
  post_id     BIGINT NOT NULL REFERENCES community_posts(id),
  reply_id    BIGINT REFERENCES community_replies(id),
  user_id     BIGINT NOT NULL REFERENCES users(id),
  reason      TEXT NOT NULL,
  resolved_at TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS community_reports_once ON community_reports (post_id, COALESCE(reply_id, 0), user_id);
CREATE TABLE IF NOT EXISTS community_blocks (
  user_id     BIGINT PRIMARY KEY REFERENCES users(id),
  blocked_by  BIGINT REFERENCES users(id),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS community_reads (
  user_id     BIGINT PRIMARY KEY REFERENCES users(id),
  seen_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO settings (key, value) VALUES ('community', '{"enabled":true}'::jsonb) ON CONFLICT (key) DO NOTHING;
-- A first post, so the community does not open empty.
INSERT INTO community_posts (user_id, kind, title, body, pinned)
  SELECT id, 'announcement', 'Welcome to our agent community', E'This is our place to help each other sell more.\n\nAsk a question when you are stuck. Share what brings you customers. Suggest what we should add to the website, and vote for the ideas you like.\n\nPlease be kind, and never post a customer''s phone number or payment details here.', true
  FROM users WHERE role = 'owner' AND status = 'active' AND NOT EXISTS (SELECT 1 FROM community_posts) ORDER BY (full_name ILIKE '%mohammed%') DESC, id LIMIT 1;
-- How many questions Shaizy answered by itself, and how many it passed to the team, per day.
CREATE TABLE IF NOT EXISTS shaizy_days (day DATE PRIMARY KEY, answered INT NOT NULL DEFAULT 0, passed INT NOT NULL DEFAULT 0);
