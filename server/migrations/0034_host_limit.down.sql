BEGIN;

CREATE OR REPLACE FUNCTION mgmt_add_remote_host(p_workspace uuid, p_agent uuid, p_address text, p_port integer, p_username text, p_label text)
RETURNS text LANGUAGE plpgsql AS $$
DECLARE
    a agents%ROWTYPE;
    v_address  text := btrim(p_address);
    v_username text := btrim(p_username);
    v_host     uuid;
BEGIN
    SELECT * INTO a FROM agents WHERE id = p_agent AND workspace_id = p_workspace FOR UPDATE;
    IF NOT FOUND THEN RETURN 'not_found'; END IF;
    IF a.revoked_at IS NOT NULL THEN RETURN 'revoked'; END IF;
    -- Hostname or IP literal (v4, or v6 without brackets): no spaces, no
    -- user@ or :port, nothing a shell or ssh option parser would read.
    IF v_address IS NULL OR v_address !~ '^[A-Za-z0-9._:-]{1,253}$' OR v_address ~ '^-' THEN
        RETURN 'invalid_address';
    END IF;
    IF p_port IS NULL OR p_port NOT BETWEEN 1 AND 65535 THEN RETURN 'invalid_port'; END IF;
    IF v_username IS NULL OR v_username !~ '^[a-z_][a-z0-9_.-]{0,31}$' THEN RETURN 'invalid_username'; END IF;
    IF EXISTS (SELECT 1 FROM agent_hosts
               WHERE agent_id = p_agent AND mode = 'ssh' AND lower(address) = lower(v_address) AND port = p_port) THEN
        RETURN 'duplicate_target';
    END IF;

    INSERT INTO hosts (workspace_id, hostname, label)
    VALUES (p_workspace, lower(v_address), NULLIF(left(btrim(p_label), 100), ''))
    RETURNING id INTO v_host;
    INSERT INTO agent_hosts (agent_id, host_id, mode, target_ref, address, port, username)
    VALUES (p_agent, v_host, 'ssh', v_host::text, lower(v_address), p_port, v_username);
    RETURN 'ok:' || v_host;
END $$;

CREATE OR REPLACE FUNCTION mgmt_set_host_archived(p_workspace uuid, p_host uuid, p_archived boolean)
RETURNS text LANGUAGE plpgsql AS $$
DECLARE
    v_merged uuid;
BEGIN
    SELECT merged_into INTO v_merged FROM hosts WHERE id = p_host AND workspace_id = p_workspace FOR UPDATE;
    IF NOT FOUND THEN RETURN 'not_found'; END IF;
    IF v_merged IS NOT NULL THEN RETURN 'merged'; END IF;
    UPDATE hosts SET archived_at = CASE WHEN p_archived THEN COALESCE(archived_at, now()) END
    WHERE id = p_host;
    RETURN 'ok';
END $$;

DROP FUNCTION workspace_has_host_slot(uuid);
ALTER TABLE workspaces DROP COLUMN host_limit;

COMMIT;
