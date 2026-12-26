-- Tells apart a number the supplier refused for good ('unverified') from one it was still checking ('checking').
ALTER TABLE blocked_numbers ADD COLUMN IF NOT EXISTS state TEXT;
