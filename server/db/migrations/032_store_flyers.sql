-- Flyers an agent or reseller puts on their own store link to show their brand to customers.
CREATE TABLE IF NOT EXISTS store_flyers (
  id          BIGSERIAL PRIMARY KEY,
  agent_id    BIGINT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  image_data  TEXT NOT NULL,
  link_url    TEXT,
  position    INTEGER NOT NULL DEFAULT 0,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS store_flyers_agent_idx ON store_flyers (agent_id, position, id);
