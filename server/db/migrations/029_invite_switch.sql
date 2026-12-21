-- Each agent and reseller can switch the invite-a-friend discount on their store on or off.
ALTER TABLE agents ADD COLUMN IF NOT EXISTS invite_enabled BOOLEAN NOT NULL DEFAULT true;

