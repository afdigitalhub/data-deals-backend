-- Project enquiries sent from the contact form on the home page.
CREATE TABLE IF NOT EXISTS enquiries (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name text NOT NULL,
  contact text NOT NULL,
  email text,
  service text NOT NULL DEFAULT '',
  budget text NOT NULL DEFAULT '',
  message text NOT NULL,
  status text NOT NULL DEFAULT 'new' CHECK (status IN ('new','replied','closed')),
  ip text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS enquiries_created_idx ON enquiries (created_at DESC);
