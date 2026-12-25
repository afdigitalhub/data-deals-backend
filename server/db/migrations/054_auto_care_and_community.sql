-- Automatic care: a failed delivery is sent again by itself (twice), and an order whose number the supplier will not serve yet is refunded by itself.
UPDATE settings SET value = value || '{"auto_retry_failed":2,"auto_refund_number":true}'::jsonb WHERE key = 'limits';

-- Numbers we refunded because the supplier was still verifying them. When the supplier accepts the number, the customer is told once.
CREATE TABLE IF NOT EXISTS number_watch (
  id            BIGSERIAL PRIMARY KEY,
  order_id      BIGINT NOT NULL UNIQUE REFERENCES orders(id),
  user_id       BIGINT REFERENCES users(id),
  phone         TEXT NOT NULL,
  network_code  TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting','ready','closed')),
  checked_at    TIMESTAMPTZ,
  ready_at      TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS number_watch_waiting_idx ON number_watch (checked_at NULLS FIRST) WHERE status = 'waiting';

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
