BEGIN;

-- The API key plugin inserts first. Unbound keys cannot authenticate.
ALTER TABLE api_tokens ADD COLUMN workspace_id uuid REFERENCES workspaces(id) ON DELETE CASCADE;
CREATE INDEX api_tokens_workspace_idx ON api_tokens (workspace_id);

-- Only a single organization can be inferred safely on upgrade.
UPDATE api_tokens SET workspace_id = (SELECT id FROM workspaces);
UPDATE oauth_consents SET reference_id = (SELECT id::text FROM workspaces);
UPDATE oauth_refresh_tokens SET reference_id = (SELECT id::text FROM workspaces);
UPDATE oauth_access_tokens SET reference_id = (SELECT id::text FROM workspaces);

COMMIT;
