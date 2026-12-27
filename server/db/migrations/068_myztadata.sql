-- MyZtaData as a supplier connection, switched OFF. Added only where DataBossHub is already used (the live site), and never twice.
-- Nothing is routed to it: orders keep going where they go today until the owner switches it on and chooses it.
INSERT INTO suppliers (code, name, adapter, is_enabled, networks, notes)
SELECT 'myztadata', 'MyZtaData', 'myztadata', false, ARRAY['MTN','TELECEL','AT'], NULL
WHERE EXISTS (SELECT 1 FROM suppliers WHERE adapter = 'databosshub') AND NOT EXISTS (SELECT 1 FROM suppliers WHERE adapter = 'myztadata' OR code = 'myztadata');
