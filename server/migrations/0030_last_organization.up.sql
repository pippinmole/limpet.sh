-- The organization a person used last. It only decides where they land when
-- an address doesn't name one (/, /dashboard, signing in); access always
-- comes from workspace_members, so this may point at an organization they
-- have since been removed from.

BEGIN;

ALTER TABLE users
    ADD COLUMN last_workspace_id uuid REFERENCES workspaces(id) ON DELETE SET NULL;

COMMIT;
