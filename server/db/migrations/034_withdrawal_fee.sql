-- Service charge kept on an agent or reseller withdrawal. The full amount leaves their profit; they receive amount - fee.
ALTER TABLE agent_withdrawals ADD COLUMN IF NOT EXISTS fee_minor BIGINT NOT NULL DEFAULT 0;
