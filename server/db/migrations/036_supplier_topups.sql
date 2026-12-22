-- Money the owner puts into each supplier's store (wallet). Suppliers do not report deposits, so they are written down here for the audit page.
CREATE TABLE IF NOT EXISTS supplier_topups (
  id           BIGSERIAL PRIMARY KEY,
  supplier_id  INT NOT NULL REFERENCES suppliers(id),
  amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
  topped_up_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  note         TEXT,
  created_by   BIGINT REFERENCES users(id),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS supplier_topups_idx ON supplier_topups (supplier_id, topped_up_at);
