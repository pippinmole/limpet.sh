CREATE TABLE throttles (
    key text PRIMARY KEY,
    window_start timestamptz NOT NULL,
    count integer NOT NULL
);
CREATE INDEX throttles_age ON throttles (window_start);
