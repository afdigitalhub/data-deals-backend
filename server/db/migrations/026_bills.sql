-- Electricity (ECG) and Ghana Water bills use the same service orders.
ALTER TABLE service_orders DROP CONSTRAINT IF EXISTS service_orders_kind_check;
ALTER TABLE service_orders ADD CONSTRAINT service_orders_kind_check CHECK (kind IN ('checker','afa','electricity','water'));
UPDATE settings SET value = value || '{"bills_enabled": true, "bills_fee_minor": 100}'::jsonb WHERE key = 'services' AND NOT (value ? 'bills_enabled');
