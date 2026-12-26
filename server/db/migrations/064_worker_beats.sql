-- Which copies of the server are running. During an update two run side by side for a moment: the older one stops taking new
-- jobs as soon as the newer one is up, so no order is ever in the hands of a copy that is about to be switched off.
CREATE TABLE IF NOT EXISTS worker_beats (worker_id TEXT PRIMARY KEY, booted_at TIMESTAMPTZ NOT NULL, beat_at TIMESTAMPTZ NOT NULL DEFAULT now());
