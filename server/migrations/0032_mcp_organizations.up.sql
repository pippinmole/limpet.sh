BEGIN;

-- The API key plugin inserts the row before the action can attach it to
-- an organization. A token without an organization cannot authenticate.
ALTER TABLE api_tokens ADD COLUMN workspace_id uuid REFERENCES workspaces(id) ON DELETE CASCADE;
CREATE INDEX api_tokens_workspace_id_idx ON api_tokens (workspace_id);

-- Replay the old MCP viewer's membership choice for existing credentials.
-- Better Auth stores the OAuth reference as text.
CREATE TEMP TABLE mcp_memberships ON COMMIT DROP AS
    SELECT DISTINCT ON (user_id) user_id, workspace_id
      FROM workspace_members ORDER BY user_id, created_at, id;

UPDATE api_tokens t SET workspace_id = m.workspace_id
  FROM mcp_memberships m WHERE m.user_id = t.user_id;
UPDATE oauth_consents c SET reference_id = m.workspace_id::text
  FROM mcp_memberships m WHERE m.user_id = c.user_id AND c.reference_id IS NULL;
UPDATE oauth_refresh_tokens t SET reference_id = m.workspace_id::text
  FROM mcp_memberships m WHERE m.user_id = t.user_id AND t.reference_id IS NULL;
UPDATE oauth_access_tokens t SET reference_id = m.workspace_id::text
  FROM mcp_memberships m WHERE m.user_id = t.user_id AND t.reference_id IS NULL;

COMMIT;
