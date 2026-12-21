-- MTN MashUp packages (DataMart) are sold from the wallet through service orders.
ALTER TABLE service_orders DROP CONSTRAINT IF EXISTS service_orders_kind_check;
ALTER TABLE service_orders ADD CONSTRAINT service_orders_kind_check CHECK (kind IN ('checker','afa','electricity','water','mashup'));
UPDATE settings SET value = value || '{"mashup_enabled": true, "mashup_markup_minor": 100}'::jsonb WHERE key = 'services' AND NOT (value ? 'mashup_enabled');
