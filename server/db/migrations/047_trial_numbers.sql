-- Numbers the admin marked "verified always" (a trial order was delivered, or the admin decided).
CREATE TABLE IF NOT EXISTS verified_numbers (
  phone        TEXT PRIMARY KEY,
  note         TEXT,
  added_by     BIGINT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
