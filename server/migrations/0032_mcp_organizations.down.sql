BEGIN;

ALTER TABLE api_tokens DROP COLUMN workspace_id;
UPDATE oauth_consents SET reference_id = NULL;
UPDATE oauth_refresh_tokens SET reference_id = NULL;
UPDATE oauth_access_tokens SET reference_id = NULL;

COMMIT;
