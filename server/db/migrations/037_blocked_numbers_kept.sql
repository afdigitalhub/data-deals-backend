-- Unverified numbers are now saved even when the block is switched off (then blocked = false: the number was allowed through).
ALTER TABLE blocked_numbers ADD COLUMN IF NOT EXISTS blocked boolean NOT NULL DEFAULT true;
