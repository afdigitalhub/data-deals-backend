-- Stage 4: admin power. Supplier routing (bundle > network > default), hold list, cancellations,
-- messages to customers/agents/sub-agents, saved assets (logo, banner), site content, and two-step login.
-- Additive only: nothing is dropped and existing rows keep working.

-- ---------- Suppliers ----------
-- Data Sika: placeholder connection. It is never called until its adapter is built from Data Sika's own API docs.
INSERT INTO suppliers (code, name, adapter, is_enabled, networks, notes)
VALUES ('datasika', 'Data Sika', 'datasika', false, ARRAY['MTN','TELECEL','AT'],
        'Waiting for API details from Data Sika. No request is ever sent until the adapter is built from their documentation.')
ON CONFLICT (code) DO NOTHING;

-- Which rule chose the supplier for an order: admin (hold list), bundle, network or default.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS route_supplier_id INT REFERENCES suppliers(id);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS route_source TEXT;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'orders_route_source_check') THEN
    ALTER TABLE orders ADD CONSTRAINT orders_route_source_check CHECK (route_source IS NULL OR route_source IN ('admin','bundle','network','default'));
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS orders_supplier_idx ON orders (supplier_id, created_at DESC) WHERE supplier_id IS NOT NULL;

INSERT INTO settings (key, value) VALUES ('routing', '{"default_supplier_id": null, "networks": {"MTN": null, "AT": null, "TELECEL": null}}')
ON CONFLICT (key) DO NOTHING;

-- ---------- Cancellations ----------
ALTER TABLE orders ADD COLUMN IF NOT EXISTS cancelled_by_role TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS cancel_reason TEXT;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'orders_cancelled_by_role_check') THEN
    ALTER TABLE orders ADD CONSTRAINT orders_cancelled_by_role_check CHECK (cancelled_by_role IS NULL OR cancelled_by_role IN ('customer','agent','sub_agent','admin'));
  END IF;
END $$;
-- Earlier cancellations were all made by agents or sub-agents from their store.
UPDATE orders o SET cancelled_by_role = CASE WHEN a.parent_agent_id IS NULL THEN 'agent' ELSE 'sub_agent' END
  FROM agents a WHERE o.cancelled_at IS NOT NULL AND o.cancelled_by_role IS NULL AND a.id = o.agent_id;

-- ---------- People: promotional opt-out and two-step login ----------
ALTER TABLE users ADD COLUMN IF NOT EXISTS promo_opt_out BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_secret_enc TEXT;        -- AES-GCM with a key derived from APP_SECRET
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_pending_enc TEXT;       -- secret being set up, not active yet
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_enabled_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_last_step BIGINT;       -- blocks re-use of the same code

CREATE TABLE IF NOT EXISTS backup_codes (
  id          BIGSERIAL PRIMARY KEY,
  user_id     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash   TEXT NOT NULL,
  used_at     TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS backup_codes_user_idx ON backup_codes (user_id) WHERE used_at IS NULL;

-- Password accepted, waiting for the authenticator code. Short-lived and single-use.
CREATE TABLE IF NOT EXISTS login_challenges (
  id          BIGSERIAL PRIMARY KEY,
  user_id     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash  TEXT NOT NULL UNIQUE,
  attempts    INT NOT NULL DEFAULT 0,
  expires_at  TIMESTAMPTZ NOT NULL,
  used_at     TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------- Uploaded images (logo, homepage banner) ----------
CREATE TABLE IF NOT EXISTS site_assets (
  id          BIGSERIAL PRIMARY KEY,
  kind        TEXT NOT NULL CHECK (kind IN ('logo','banner','page')),
  mime        TEXT NOT NULL CHECK (mime IN ('image/png','image/jpeg','image/webp')),
  bytes       BYTEA NOT NULL,
  sha256      TEXT NOT NULL,
  width       INT,
  height      INT,
  created_by  BIGINT REFERENCES users(id),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------- Messages ----------
CREATE TABLE IF NOT EXISTS message_campaigns (
  id              BIGSERIAL PRIMARY KEY,
  kind            TEXT NOT NULL CHECK (kind IN ('promo','service')),
  audience        JSONB NOT NULL,
  audience_label  TEXT NOT NULL,
  channels        TEXT[] NOT NULL,
  title           TEXT NOT NULL,
  body            TEXT NOT NULL,
  recipients      INT NOT NULL DEFAULT 0,
  opted_out       INT NOT NULL DEFAULT 0,
  in_app_sent     INT NOT NULL DEFAULT 0,
  sms_sent        INT NOT NULL DEFAULT 0,
  sms_failed      INT NOT NULL DEFAULT 0,
  whatsapp_links  INT NOT NULL DEFAULT 0,
  sms_provider    TEXT,
  est_cost_minor  BIGINT NOT NULL DEFAULT 0,
  created_by      BIGINT REFERENCES users(id),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS message_deliveries (
  id           BIGSERIAL PRIMARY KEY,
  campaign_id  BIGINT NOT NULL REFERENCES message_campaigns(id),
  user_id      BIGINT REFERENCES users(id),
  phone        TEXT,
  channel      TEXT NOT NULL CHECK (channel IN ('in_app','sms','whatsapp')),
  status       TEXT NOT NULL CHECK (status IN ('sent','failed','prepared','skipped')),
  error        TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS message_deliveries_campaign_idx ON message_deliveries (campaign_id);

-- ---------- Site content defaults (editable in Admin, no redeploy) ----------
INSERT INTO settings (key, value) VALUES
  ('brand', '{"primary": "#0A3D2C", "accent": "#E0B040", "short_name": "AIG Data", "logo_asset_id": null}'),
  ('homepage', '{"kicker": "MTN · AirtelTigo · Telecel", "headline": "Buy cheap data in seconds", "lead": "Pay with Mobile Money or card. Most bundles arrive in minutes, and you can follow every order live.",
                 "banner": {"enabled": false, "title": "", "text": "", "cta_label": "", "cta_url": "", "image_asset_id": null}}'),
  ('pages', '{"about": null, "terms": null, "privacy": null, "refund_policy": null, "faq": null}'),
  ('messaging', '{"sms_provider": "arkesel", "sender_id": "AIGDATA", "sms_unit_cost_minor": 3}'),
  ('security', '{"require_staff_2fa": false}')
ON CONFLICT (key) DO NOTHING;
