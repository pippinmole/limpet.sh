CREATE TABLE agent_refusals (
    agent_id uuid NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    target_ref text NOT NULL,
    reason text NOT NULL CHECK (reason IN ('too_large', 'host_limit', 'host_archived')),
    hostname text,
    refused_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (agent_id, target_ref)
);
