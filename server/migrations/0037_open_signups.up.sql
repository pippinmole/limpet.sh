ALTER TABLE users ADD COLUMN open_signup_at timestamptz;
CREATE INDEX users_open_signup_at_idx ON users (open_signup_at)
WHERE open_signup_at IS NOT NULL AND NOT email_verified;
