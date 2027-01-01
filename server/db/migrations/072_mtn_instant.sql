-- MTN Instant from Datahub: a second separate MTN package beside MTN Express. Additive only, and nothing is on sale after this runs.
-- It uses the same protected 'express' category, so prizes, free codes, bulk lists and normal price lists can never pick it.
-- The supplier code INSTANT tells it apart from MTN Express.
INSERT INTO products (kind, network_code, name, category, data_mb, price_minor, fee_minor, cost_minor, manual_fulfilment_allowed, supplier_id, supplier_product_code, sort_order, status)
SELECT 'data', 'MTN', 'MTN Instant ' || v.gb || 'GB', 'express', v.gb * 1024, v.price, 0, v.cost, false, s.id, 'INSTANT', 1100 + v.gb, 'paused'
FROM (SELECT id FROM suppliers WHERE adapter = 'datahub' ORDER BY id LIMIT 1) s
CROSS JOIN (VALUES (1,520,490),(2,1040,980),(3,1550,1470),(4,2060,1960),(5,2560,2450),(6,3070,2940),(8,4080,3920),(10,4960,4760),(15,7440,7160),
  (20,9900,9550),(25,12300,11850),(30,14800,14250),(40,19750,19050),(50,24600,23700)) AS v(gb, price, cost)
WHERE NOT EXISTS (SELECT 1 FROM products WHERE category = 'express' AND supplier_product_code = 'INSTANT');
