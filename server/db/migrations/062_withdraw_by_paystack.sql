-- A withdrawal the owner approves can be sent by Paystack. Our reference is saved before Paystack is asked, so one withdrawal is never sent twice.
ALTER TABLE agent_withdrawals ADD COLUMN IF NOT EXISTS transfer_ref TEXT;
ALTER TABLE agent_withdrawals ADD COLUMN IF NOT EXISTS transfer_state TEXT;
ALTER TABLE agent_withdrawals ADD COLUMN IF NOT EXISTS transfer_error TEXT;
ALTER TABLE agent_withdrawals ADD COLUMN IF NOT EXISTS transfer_started_at TIMESTAMPTZ;
CREATE UNIQUE INDEX IF NOT EXISTS agent_withdrawals_transfer_ref_uq ON agent_withdrawals (transfer_ref) WHERE transfer_ref IS NOT NULL;
-- The Mobile Money number or card that paid, as Paystack shows it (partly hidden), so a refund record can say where the money went.
ALTER TABLE payments ADD COLUMN IF NOT EXISTS payer TEXT;
