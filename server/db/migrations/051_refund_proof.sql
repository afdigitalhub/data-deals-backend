-- What the customer tells us to prove they paid (time and the MoMo transaction ID), shown to the admin next to the real payment.
ALTER TABLE refunds ADD COLUMN IF NOT EXISTS proof_time TEXT;
ALTER TABLE refunds ADD COLUMN IF NOT EXISTS proof_txn TEXT;
