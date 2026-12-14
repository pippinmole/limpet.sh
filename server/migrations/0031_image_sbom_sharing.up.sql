BEGIN;

ALTER TABLE image_sbom_state DROP CONSTRAINT image_sbom_state_source_ck,
    ADD CONSTRAINT image_sbom_state_source_ck CHECK (
        source IS NULL OR source = 'attestation'
        OR (source = 'server-syft' AND owner_workspace_id IS NULL)
        OR (source = 'agent-syft' AND owner_workspace_id IS NOT NULL));

-- Old lists have no record of which repository supplied them. Only keep
-- sharing if there is a current digest and every digest is an official
-- Docker Hub image (including the shorthand for library images).
CREATE TEMP TABLE private_attestations ON COMMIT DROP AS
SELECT s.id
FROM image_sbom_state s
WHERE s.source = 'attestation' AND s.owner_workspace_id IS NULL
  AND NOT COALESCE((
    SELECT bool_and(d IS NOT NULL AND d COLLATE "C" ~
        '^((docker[.]io|index[.]docker[.]io|registry-1[.]docker[.]io)/)?(library/)?[a-z0-9]+(([.]|__?|-+)[a-z0-9]+)*(:[A-Za-z0-9_][A-Za-z0-9_.-]{0,127})?@sha256:[a-f0-9]{64}$')
    FROM host_images hi, unnest(hi.repo_digests) d
    WHERE hi.removed_at IS NULL AND hi.image_id = s.image_id
      AND hi.os = s.os AND hi.arch = s.arch AND hi.variant = s.variant
  ), false);

-- Preserve the list on single-organization installs unless the owner
-- already has a row. Otherwise discard it and let the sweep refetch.
UPDATE image_sbom_state s SET owner_workspace_id = w.id
FROM private_attestations p, workspaces w
WHERE s.id = p.id AND (SELECT count(*) FROM workspaces) = 1
  AND NOT EXISTS (
    SELECT 1 FROM image_sbom_state own
    WHERE own.owner_workspace_id = w.id AND own.image_id = s.image_id
      AND own.os = s.os AND own.arch = s.arch AND own.variant = s.variant);

DELETE FROM image_sbom_state s USING private_attestations p
WHERE s.id = p.id AND s.owner_workspace_id IS NULL;

COMMIT;
