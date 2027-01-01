-- TEMPO can now keep facts about the owner, and short names for people ("my woman" means a saved person).
ALTER TABLE tempo_items ADD COLUMN IF NOT EXISTS value text;
ALTER TABLE tempo_items DROP CONSTRAINT IF EXISTS tempo_items_kind_check;
ALTER TABLE tempo_items ADD CONSTRAINT tempo_items_kind_check CHECK (kind IN ('note','todo','person','fact','nick'));
CREATE UNIQUE INDEX IF NOT EXISTS tempo_nick_uq ON tempo_items (user_id, text) WHERE kind = 'nick';
