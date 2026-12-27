-- Money the owner says he took out of the business. A note for the owner only: it never moves money.
CREATE TABLE IF NOT EXISTS owner_takeouts (
  id            BIGSERIAL PRIMARY KEY,
  amount_minor  BIGINT NOT NULL CHECK (amount_minor > 0),
  taken_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  note          TEXT,
  created_by    BIGINT REFERENCES users(id),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
