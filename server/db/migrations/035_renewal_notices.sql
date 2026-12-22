-- Which month-end we already warned an agent or reseller about, so each warning is sent once.
ALTER TABLE agents ADD COLUMN IF NOT EXISTS renew_reminded_for TIMESTAMPTZ;
ALTER TABLE agents ADD COLUMN IF NOT EXISTS renew_ended_for TIMESTAMPTZ;
