-- Datahub Ghana as a supplier. It starts switched off: no order goes to it until the owner switches it on and chooses it.
INSERT INTO suppliers (code, name, adapter, is_enabled, networks)
SELECT 'datahub', 'Datahub Ghana', 'datahub', false, ARRAY['MTN','TELECEL','AT'] WHERE NOT EXISTS (SELECT 1 FROM suppliers WHERE adapter LIKE 'datahub%' OR code = 'datahub');
