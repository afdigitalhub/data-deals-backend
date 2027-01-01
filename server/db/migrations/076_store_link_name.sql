-- A store link can be renamed without breaking links already shared: the old name keeps opening the same store.
CREATE TABLE IF NOT EXISTS agent_old_slugs (
  slug TEXT PRIMARY KEY,
  agent_id BIGINT NOT NULL REFERENCES agents(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- The coloured top of the store page (logo, name, group button) can be taken off per store.
ALTER TABLE agents ADD COLUMN IF NOT EXISTS store_banner BOOLEAN NOT NULL DEFAULT true;

-- The owner's own store: new link name, and no top banner. Does nothing where that store does not exist or the name is taken.
DO $$
DECLARE a_id BIGINT; holder RECORD;
BEGIN
  SELECT id INTO a_id FROM agents WHERE lower(slug) = 'richy-s-data-hub';
  IF a_id IS NULL THEN RAISE NOTICE 'store link: old name not found'; RETURN; END IF;
  UPDATE agents SET store_banner = false, updated_at = now() WHERE id = a_id;
  SELECT a.status, a.store_name, (SELECT count(*) FROM orders o WHERE o.agent_id = a.id) AS orders INTO holder FROM agents a WHERE lower(a.slug) = 'richie-s-data-center';
  IF FOUND THEN
    RAISE NOTICE 'store link: new name is taken (status %, orders %)', holder.status, holder.orders; RETURN;
  END IF;
  INSERT INTO agent_old_slugs (slug, agent_id) VALUES ('richy-s-data-hub', a_id) ON CONFLICT (slug) DO NOTHING;
  UPDATE agents SET slug = 'richie-s-data-center', updated_at = now() WHERE id = a_id;
  RAISE NOTICE 'store link: renamed';
END $$;
