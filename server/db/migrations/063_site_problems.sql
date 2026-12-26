-- What is wrong right now, found by the check that runs every minute. A row is told once, reminded, and closed when it is fixed.
CREATE TABLE IF NOT EXISTS site_problems (key TEXT PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL, link TEXT NOT NULL, first_at TIMESTAMPTZ NOT NULL DEFAULT now(), told_at TIMESTAMPTZ, fixed_at TIMESTAMPTZ);
