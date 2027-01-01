-- TEMPO, the owner's private voice helper: notes, to-dos and people. Nobody else can read it.
CREATE TABLE IF NOT EXISTS tempo_items (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('note','todo','person')),
  text text NOT NULL CHECK (length(text) BETWEEN 1 AND 5000),
  phone text,
  due_at timestamptz,
  done boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (kind <> 'person' OR phone IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS tempo_items_user_idx ON tempo_items (user_id, kind, created_at DESC);
