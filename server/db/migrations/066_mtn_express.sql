-- MTN Express: its own section with its own prices. Additive only, and nothing is on sale after this runs.
-- An Express bundle on sale has the status 'express', never 'live', so every list, prize, free code and store that
-- looks for 'live' bundles can never pick one by mistake.
ALTER TABLE products DROP CONSTRAINT IF EXISTS products_status_check;
ALTER TABLE products ADD CONSTRAINT products_status_check CHECK (status IN ('draft','live','paused','express'));
ALTER TABLE products DROP CONSTRAINT IF EXISTS products_category_check;
ALTER TABLE products ADD CONSTRAINT products_category_check CHECK (category IN ('daily','weekly','monthly','non_expiry','other','airtime','express'));
ALTER TABLE products DROP CONSTRAINT IF EXISTS products_express_check;
ALTER TABLE products ADD CONSTRAINT products_express_check CHECK ((status <> 'express' OR category = 'express') AND (category <> 'express' OR status <> 'live'));

INSERT INTO products (kind, network_code, name, category, data_mb, price_minor, fee_minor, cost_minor, manual_fulfilment_allowed, supplier_id, supplier_product_code, sort_order, status)
SELECT 'data', 'MTN', 'MTN Express ' || v.gb || 'GB', 'express', v.gb * 1024, v.price, 0, v.cost, false, s.id, 'EXPRESS', 900 + v.gb, 'paused'
FROM (SELECT id FROM suppliers WHERE adapter = 'databosshub' ORDER BY id LIMIT 1) s
CROSS JOIN (VALUES (1,500,405),(2,1000,810),(3,1450,1215),(4,1830,1620),(5,2300,2025),(6,2680,2430),(8,3530,3240),(10,4320,4050),(15,6450,6075),
  (20,8450,8100),(25,10400,10125),(30,12500,12150),(40,16600,16200),(50,20800,20250),(100,42000,40500)) AS v(gb, price, cost)
WHERE NOT EXISTS (SELECT 1 FROM products WHERE category = 'express');
