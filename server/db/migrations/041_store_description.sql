-- What each agent or reseller writes about their store. It shows on the store page and in the preview card when the link is shared (WhatsApp, Telegram).
ALTER TABLE agents ADD COLUMN IF NOT EXISTS store_description TEXT;
