-- When the supplier itself last gave a final no for a number. Its own check can say yes a minute later and still refuse the order, so the no is remembered.
ALTER TABLE blocked_numbers ADD COLUMN IF NOT EXISTS refused_at TIMESTAMPTZ;
