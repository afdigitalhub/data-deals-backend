-- Agents can give their date of birth (YYYY-MM-DD). On the day, the agent and the owners get a birthday message, once a year.
ALTER TABLE agents ADD COLUMN IF NOT EXISTS birth_date TEXT;
ALTER TABLE agents ADD COLUMN IF NOT EXISTS birthday_greeted_year INT;
