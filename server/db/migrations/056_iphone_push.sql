-- iPhones refused our general notices because of a label we sent, and some were switched off after five refusals. They get them again.
UPDATE push_subscriptions SET disabled_at = NULL, failure_count = 0, updated_at = now() WHERE disabled_at IS NOT NULL AND endpoint LIKE 'https://web.push.apple.com/%';
