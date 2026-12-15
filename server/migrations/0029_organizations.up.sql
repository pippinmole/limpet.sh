-- Organizations and memberships (docs/superpowers/specs/2026-12-13-multi-
-- tenant-organizations-design.md): a workspaces row is an organization, and
-- the role a person has lives on their membership of it, not on the user.
--
-- workspaces gains a slug (the address: /<slug>/...), a logo and free-form
-- metadata, which Better Auth's organization plugin expects. workspace_members
-- holds (workspace, user, role) with roles owner, admin and member;
-- workspace_invitations holds pending invitations. sessions gains
-- active_workspace_id, which the plugin writes. It only remembers the last
-- organization used and never decides what someone may access.
--
-- Existing data: every user becomes a member of the install's workspace (the
-- oldest one, as joinSeededWorkspace in apps/web/src/lib/auth.ts picks it).
-- An admin becomes an owner, so nobody loses a power, and a member stays a
-- member. Disabled accounts keep their role and stay disabled. users.role is
-- dropped. Users without any workspace stop the migration: there is nothing
-- to make them members of, and who was an admin would be lost.
--
-- Slugs: the workspace name lowercased, each run of anything outside a-z and
-- 0-9 turned into one hyphen, trimmed of hyphens, cut to 40 characters and
-- trimmed again. A result under 3 characters, a reserved word, or
-- 'default-workspace' (the name 0023 seeded) becomes 'default'. Several
-- workspaces can give the same slug; the oldest (created_at, id) keeps it
-- and the later ones get -2, -3, ..., cut so the whole slug stays within 40
-- characters, skipping any slug that is another workspace's own.
--
-- The reserved list is the same as the web app's (apps/web, reserved slugs).

BEGIN;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM users) AND NOT EXISTS (SELECT 1 FROM workspaces) THEN
        RAISE EXCEPTION '0029: there are users but no workspace to make them members of. Nothing was changed. Add one (INSERT INTO workspaces (name) VALUES (''Default workspace'')), clear the failed attempt (UPDATE schema_migrations SET version = 28, dirty = false) and migrate again.';
    END IF;
END $$;

ALTER TABLE workspaces
    ADD COLUMN slug     text,
    ADD COLUMN logo     text,
    ADD COLUMN metadata text;

DO $$
DECLARE
    reserved text[] := ARRAY[
        'account', 'admin', 'api', 'app', 'assets', 'auth', 'billing', 'blog',
        'change-password', 'contact', 'dashboard', 'docs', 'forgot-password',
        'help', 'invite', 'legal', 'login', 'logout', 'new', 'no-organization',
        'oauth', 'pricing', 'privacy', 'public', 'reset-password', 'security',
        'settings', 'signup', 'static', 'status', 'support', 'terms',
        'verify-email', 'well-known', 'www'];
    r         record;
    base      text;
    candidate text;
    n         int;
BEGIN
    CREATE TEMP TABLE _natural_slugs ON COMMIT DROP AS
    SELECT id, created_at, slug FROM (
        SELECT id, created_at,
               trim(both '-' from left(trim(both '-' from
                   regexp_replace(lower(name), '[^a-z0-9]+', '-', 'g')), 40)) AS slug
          FROM workspaces) s;
    UPDATE _natural_slugs
       SET slug = 'default'
     WHERE length(slug) < 3 OR slug = ANY (reserved) OR slug = 'default-workspace';

    CREATE TEMP TABLE _assigned_slugs (slug text PRIMARY KEY) ON COMMIT DROP;

    FOR r IN SELECT id, slug FROM _natural_slugs ORDER BY created_at, id LOOP
        candidate := r.slug;
        n := 1;
        WHILE EXISTS (SELECT 1 FROM _assigned_slugs WHERE slug = candidate)
           OR EXISTS (SELECT 1 FROM _natural_slugs WHERE slug = candidate AND id <> r.id AND candidate <> r.slug) LOOP
            n := n + 1;
            base := trim(both '-' from left(r.slug, 40 - length('-' || n)));
            candidate := base || '-' || n;
        END LOOP;
        INSERT INTO _assigned_slugs VALUES (candidate);
        UPDATE workspaces SET slug = candidate WHERE id = r.id;
    END LOOP;
END $$;

-- The default keeps Go fixtures and tests that insert only a name working.
ALTER TABLE workspaces
    ALTER COLUMN slug SET DEFAULT 'org-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 12),
    ALTER COLUMN slug SET NOT NULL,
    ADD CONSTRAINT workspaces_slug_key UNIQUE (slug);

CREATE TABLE workspace_members (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role         text NOT NULL CONSTRAINT workspace_members_role_ck CHECK (role IN ('owner', 'admin', 'member')),
    created_at   timestamptz NOT NULL DEFAULT now(),
    UNIQUE (workspace_id, user_id)
);
CREATE INDEX workspace_members_user_id_idx ON workspace_members (user_id);

CREATE TABLE workspace_invitations (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    email        text NOT NULL,
    role         text,
    status       text NOT NULL DEFAULT 'pending',
    inviter_id   uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at   timestamptz NOT NULL,
    created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX workspace_invitations_email_idx ON workspace_invitations (lower(email));
CREATE INDEX workspace_invitations_workspace_id_idx ON workspace_invitations (workspace_id);
CREATE INDEX workspace_invitations_inviter_id_idx ON workspace_invitations (inviter_id);

ALTER TABLE sessions
    ADD COLUMN active_workspace_id uuid REFERENCES workspaces(id) ON DELETE SET NULL;
CREATE INDEX sessions_active_workspace_id_idx ON sessions (active_workspace_id);

INSERT INTO workspace_members (workspace_id, user_id, role, created_at)
SELECT (SELECT id FROM workspaces ORDER BY created_at, id LIMIT 1),
       u.id,
       CASE u.role WHEN 'admin' THEN 'owner' ELSE 'member' END,
       u.created_at
  FROM users u;

ALTER TABLE users DROP COLUMN role;

COMMIT;
