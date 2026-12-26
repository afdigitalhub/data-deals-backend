-- Scheduled orders: once, or every day, week or month. Always paid from the customer's wallet at the chosen time, never on credit.
CREATE TABLE IF NOT EXISTS schedules (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id),
  product_id BIGINT NOT NULL REFERENCES products(id),
  phone TEXT NOT NULL,
  repeat TEXT NOT NULL CHECK (repeat IN ('once','daily','weekly','monthly')),
  month_day INT NOT NULL CHECK (month_day BETWEEN 1 AND 31),
  next_at TIMESTAMPTZ NOT NULL,
  times_left INT CHECK (times_left IS NULL OR times_left >= 0),
  price_minor BIGINT NOT NULL CHECK (price_minor > 0),
  any_price BOOLEAN NOT NULL DEFAULT false,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','done','cancelled')),
  why TEXT,
  tries INT NOT NULL DEFAULT 0,
  retry_at TIMESTAMPTZ,
  busy_at TIMESTAMPTZ,
  missed INT NOT NULL DEFAULT 0,
  created_by BIGINT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS schedules_due_idx ON schedules (next_at) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS schedules_user_idx ON schedules (user_id, id DESC);
CREATE TABLE IF NOT EXISTS schedule_runs (
  id BIGSERIAL PRIMARY KEY,
  schedule_id BIGINT NOT NULL REFERENCES schedules(id) ON DELETE CASCADE,
  due_at TIMESTAMPTZ NOT NULL,
  result TEXT NOT NULL CHECK (result IN ('sent','missed')),
  order_ref TEXT,
  note TEXT,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (schedule_id, due_at)
);
