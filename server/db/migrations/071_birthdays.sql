-- What was done for an agent's or sub-agent's birthday, once for each year. Additive only.
CREATE TABLE IF NOT EXISTS agent_birthdays (
  agent_id     BIGINT NOT NULL REFERENCES agents(id),
  year         INTEGER NOT NULL,
  sms_at       TIMESTAMPTZ,
  free_code_id BIGINT UNIQUE REFERENCES free_codes(id),
  PRIMARY KEY (agent_id, year)
);
