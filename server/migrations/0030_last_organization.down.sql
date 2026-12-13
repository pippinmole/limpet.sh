-- Reverses 0030_last_organization: everyone lands in their oldest
-- organization again.

BEGIN;

ALTER TABLE users DROP COLUMN last_workspace_id;

COMMIT;
