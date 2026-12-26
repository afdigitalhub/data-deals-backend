-- The admin's reward wheel for agents and sub agents: spins earned by delivered store orders. Off until the admin switches it on.
ALTER TABLE spins DROP CONSTRAINT IF EXISTS spins_source_check;
ALTER TABLE spins ADD CONSTRAINT spins_source_check CHECK (source IN ('order','daily','agent'));
INSERT INTO settings (key, value) VALUES ('agent_wheel', '{"enabled":false,"who":"both","orders":5,"spins":1,"win_percent":10,"prize_gb":1,"weekly_budget_minor":5000,"counts_from":null}') ON CONFLICT (key) DO NOTHING;
