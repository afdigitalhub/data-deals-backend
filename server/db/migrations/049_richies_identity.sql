-- Richie's Data Center: his own identity and price list. Runs on his own fresh database only.
UPDATE settings SET value = value || '{"name":"Richie’s Data Center","tagline":"Fast data. Fair prices.","support_phone":"0247141402","whatsapp_number":"233247141402","address":null,"show_founders":false,"founders":[{"name":"Richard Tetteh","title":"Founder & CEO"}]}'::jsonb WHERE key = 'business';
UPDATE settings SET value = jsonb_set(jsonb_set(jsonb_set(value, '{primary}', '"#1B3DD6"'), '{accent}', '"#F5B800"'), '{short_name}', '"Richie’s"') WHERE key = 'brand';
UPDATE settings SET value = jsonb_set(value, '{sender_id}', '"RICHIESDATA"') WHERE key = 'messaging';

-- Replace the AIG starter prices with Richard's retail prices (nothing has been ordered yet on a fresh database).
DELETE FROM products WHERE kind = 'data' AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.product_id = products.id);
INSERT INTO products (kind, network_code, name, category, data_mb, validity_label, currency, price_minor, fee_minor, sort_order, status, manual_fulfilment_allowed)
SELECT v.kind, v.network_code, v.name, v.category, v.data_mb, v.validity_label, v.currency, v.price_minor, v.fee_minor, v.sort_order, 'live', true
FROM (VALUES
  ('data','MTN','1GB','other',1024,NULL,'GHS',600,0,1)
, ('data','MTN','2GB','other',2048,NULL,'GHS',1200,0,2)
, ('data','MTN','3GB','other',3072,NULL,'GHS',1650,0,3)
, ('data','MTN','4GB','other',4096,NULL,'GHS',2200,0,4)
, ('data','MTN','5GB','other',5120,NULL,'GHS',2600,0,5)
, ('data','MTN','8GB','other',8192,NULL,'GHS',4200,0,8)
, ('data','MTN','10GB','other',10240,NULL,'GHS',5100,0,10)
, ('data','MTN','15GB','other',15360,NULL,'GHS',7000,0,15)
, ('data','MTN','20GB','other',20480,NULL,'GHS',10000,0,20)
, ('data','TELECEL','5GB','other',5120,NULL,'GHS',2600,0,5)
, ('data','TELECEL','10GB','other',10240,NULL,'GHS',5000,0,10)
, ('data','TELECEL','15GB','other',15360,NULL,'GHS',6700,0,15)
, ('data','TELECEL','20GB','other',20480,NULL,'GHS',9000,0,20)
, ('data','TELECEL','25GB','other',25600,NULL,'GHS',12000,0,25)
, ('data','TELECEL','30GB','other',30720,NULL,'GHS',14000,0,30)
, ('data','TELECEL','40GB','other',40960,NULL,'GHS',20000,0,40)
, ('data','AT','1GB','other',1024,NULL,'GHS',600,0,1)
, ('data','AT','2GB','other',2048,NULL,'GHS',1200,0,2)
, ('data','AT','3GB','other',3072,NULL,'GHS',1600,0,3)
, ('data','AT','4GB','other',4096,NULL,'GHS',2150,0,4)
, ('data','AT','5GB','other',5120,NULL,'GHS',2600,0,5)
, ('data','AT','8GB','other',8192,NULL,'GHS',4000,0,8)
, ('data','AT','10GB','other',10240,NULL,'GHS',5000,0,10)
, ('data','AT','15GB','other',15360,NULL,'GHS',6700,0,15)
, ('data','AT','20GB','other',20480,NULL,'GHS',9000,0,20)
) AS v(kind, network_code, name, category, data_mb, validity_label, currency, price_minor, fee_minor, sort_order)
WHERE NOT EXISTS (SELECT 1 FROM products WHERE kind = 'data');

UPDATE settings SET value = value || '{"kicker":"MTN · Telecel · AirtelTigo","headline":"Data bundles, sent to any number in minutes.","lead":"Pick the network, enter the number and pay with Mobile Money or card. Your bundle goes straight to that number, and you can track every order."}'::jsonb WHERE key = 'homepage';

-- Agent prices: a starting point of about 5% under retail, to the nearest 5 pesewas. Richard can change any of them in Admin.
INSERT INTO agent_cost_prices (product_id, price_minor)
SELECT id, GREATEST(5, (floor(price_minor * 0.95 / 5) * 5)::bigint) FROM products WHERE kind = 'data'
ON CONFLICT (product_id) DO NOTHING;

-- The delivery-time card shows guesses until real deliveries exist. Richard can switch it on in Admin once he has orders.
UPDATE settings SET value = jsonb_set(value, '{enabled}', 'false') WHERE key = 'eta';
