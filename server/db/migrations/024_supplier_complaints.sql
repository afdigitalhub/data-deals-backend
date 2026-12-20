-- Report to Supplier: one complaint channel per supplier, with the supplier's reply tracked.
ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS contact_whatsapp TEXT;
ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS contact_email TEXT;
CREATE TABLE IF NOT EXISTS supplier_complaints (
  id               SERIAL PRIMARY KEY,
  supplier_id      INT NOT NULL REFERENCES suppliers(id),
  order_id         BIGINT REFERENCES orders(id),
  order_reference  TEXT,
  supplier_reference TEXT,
  recipient_phone  TEXT,
  subject          TEXT NOT NULL,
  message          TEXT NOT NULL,
  status           TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','sent','replied','resolved')),
  reply            TEXT,
  created_by       BIGINT REFERENCES users(id),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  replied_at       TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS supplier_complaints_supplier_idx ON supplier_complaints (supplier_id, created_at DESC);
