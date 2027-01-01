-- Refer friends, get free data, with or without an account: a person gives the number that should receive the data and gets a link.
-- Friends who open it buy straight away. Every friend, prize and claim is kept for the owner. Additive only.
CREATE TABLE IF NOT EXISTS gift_links (
  id         BIGSERIAL PRIMARY KEY,
  code       TEXT NOT NULL UNIQUE,
  user_id    BIGINT UNIQUE REFERENCES users(id),   -- empty for a person without an account
  phone      TEXT,                                 -- the number that receives the free data
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT gift_links_owner CHECK (user_id IS NOT NULL OR phone IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS gift_links_guest_phone_uq ON gift_links (phone) WHERE user_id IS NULL;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS gift_link_id BIGINT REFERENCES gift_links(id);
CREATE INDEX IF NOT EXISTS orders_gift_link_idx ON orders (gift_link_id) WHERE gift_link_id IS NOT NULL;
ALTER TABLE referral_gifts ALTER COLUMN user_id DROP NOT NULL;
ALTER TABLE referral_gifts ADD COLUMN IF NOT EXISTS link_id BIGINT REFERENCES gift_links(id);
ALTER TABLE referral_gifts ADD COLUMN IF NOT EXISTS phone TEXT;          -- the number at the moment of the claim
ALTER TABLE referral_gifts ADD COLUMN IF NOT EXISTS asked_at TIMESTAMPTZ; -- the winner tapped Claim; the admin sends the data
ALTER TABLE referral_gifts ADD COLUMN IF NOT EXISTS refused_at TIMESTAMPTZ;
ALTER TABLE referral_gifts ADD COLUMN IF NOT EXISTS refuse_note TEXT;
CREATE TABLE IF NOT EXISTS gift_buyers (
  id         BIGSERIAL PRIMARY KEY,
  link_id    BIGINT NOT NULL REFERENCES gift_links(id),
  order_id   BIGINT NOT NULL UNIQUE REFERENCES orders(id),
  phone      TEXT NOT NULL,                       -- the number the friend bought for
  status     TEXT NOT NULL CHECK (status IN ('counted','check','blocked','small','refunded')),
  note       TEXT,
  gift_id    BIGINT REFERENCES referral_gifts(id), -- a friend counts towards one prize only
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS gift_buyers_link_idx ON gift_buyers (link_id);
CREATE UNIQUE INDEX IF NOT EXISTS gift_buyers_once_uq ON gift_buyers (phone) WHERE status IN ('counted','check');
