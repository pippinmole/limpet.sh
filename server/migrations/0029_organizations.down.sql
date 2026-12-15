-- Reverses 0029_organizations: users.role comes back with its 0023
-- definition. A person is an admin if they are an owner or admin of any
-- workspace, else a member. Slugs, logos, metadata, memberships and
-- invitations are discarded.
--
-- Accounts with no membership are disabled: before 0029 every enabled account
-- sees the workspace, so people removed from their organization would get
-- their access back. An admin can enable them again.

BEGIN;

ALTER TABLE users
    ADD COLUMN role text NOT NULL DEFAULT 'member'
        CONSTRAINT users_role_ck CHECK (role IN ('admin', 'member'));
UPDATE users u SET role = 'admin'
 WHERE EXISTS (SELECT 1 FROM workspace_members m
                WHERE m.user_id = u.id AND m.role IN ('owner', 'admin'));

UPDATE users u SET disabled_at = COALESCE(disabled_at, now())
 WHERE NOT EXISTS (SELECT 1 FROM workspace_members m WHERE m.user_id = u.id);

ALTER TABLE sessions DROP COLUMN active_workspace_id;
DROP TABLE workspace_invitations;
DROP TABLE workspace_members;
ALTER TABLE workspaces
    DROP COLUMN slug,
    DROP COLUMN logo,
    DROP COLUMN metadata;

COMMIT;
