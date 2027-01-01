-- TEMPO can call the owner at a time he asked for, and remind him when TEMPO is closed.
CREATE TABLE IF NOT EXISTS tempo_calls (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  text text NOT NULL DEFAULT '' CHECK (length(text) <= 300),
  due_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting','ringing','answered','missed','cancelled')),
  rings integer NOT NULL DEFAULT 0,
  next_ring_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS tempo_calls_open_idx ON tempo_calls (next_ring_at) WHERE status IN ('waiting','ringing');
CREATE TABLE IF NOT EXISTS tempo_phones (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint text NOT NULL UNIQUE,
  p256dh text NOT NULL,
  auth text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE tempo_items ADD COLUMN IF NOT EXISTS told_at timestamptz;
