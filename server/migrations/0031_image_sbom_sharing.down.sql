BEGIN;

-- The old worker only knows how to fetch shared attestations.
DELETE FROM image_sbom_state
WHERE (owner_workspace_id IS NOT NULL AND source = 'attestation')
   OR (owner_workspace_id IS NULL AND reason = 'published package list is private to the organizations that use this repository');

ALTER TABLE image_sbom_state DROP CONSTRAINT image_sbom_state_source_ck,
    ADD CONSTRAINT image_sbom_state_source_ck CHECK (
        source IS NULL
        OR (source IN ('attestation', 'server-syft') AND owner_workspace_id IS NULL)
        OR (source = 'agent-syft' AND owner_workspace_id IS NOT NULL));

COMMIT;
