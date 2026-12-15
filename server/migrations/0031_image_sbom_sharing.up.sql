BEGIN;

ALTER TABLE image_sbom_state DROP CONSTRAINT image_sbom_state_source_ck,
    ADD CONSTRAINT image_sbom_state_source_ck CHECK (
        source IS NULL OR source = 'attestation'
        OR (source = 'server-syft' AND owner_workspace_id IS NULL)
        OR (source = 'agent-syft' AND owner_workspace_id IS NOT NULL));

-- Legacy attestations lack publisher provenance. Even an official
-- repository reported today cannot establish which repository supplied
-- an earlier list, so none of those lists may remain shared.
-- Preserve the list on single-organization installs unless the owner
-- already has a row. Otherwise discard it and let the sweep refetch.
UPDATE image_sbom_state s SET owner_workspace_id = w.id
FROM workspaces w
WHERE s.source = 'attestation' AND s.owner_workspace_id IS NULL
  AND (SELECT count(*) FROM workspaces) = 1
  AND NOT EXISTS (
    SELECT 1 FROM image_sbom_state own
    WHERE own.owner_workspace_id = w.id AND own.image_id = s.image_id
      AND own.os = s.os AND own.arch = s.arch AND own.variant = s.variant);

DELETE FROM image_sbom_state
WHERE source = 'attestation' AND owner_workspace_id IS NULL;

COMMIT;
