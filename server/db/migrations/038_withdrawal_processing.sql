-- Withdrawals get a "processing" step between requested and paid.
ALTER TABLE agent_withdrawals DROP CONSTRAINT IF EXISTS agent_withdrawals_status_check;
ALTER TABLE agent_withdrawals ADD CONSTRAINT agent_withdrawals_status_check CHECK (status IN ('requested','processing','paid','rejected'));
