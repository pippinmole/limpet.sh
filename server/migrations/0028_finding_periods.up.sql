-- Vulnerability history for the Overview's graphs (DOMAIN_MODEL.md §3.6).
--
-- findings keeps one row per (host, dedup_key) and only its latest
-- transitions: reopening wipes resolved_at, and severity is the current one.
-- finding_periods keeps one row per stretch a finding was open at one
-- severity, so "how many were open on that day" stays answerable.
--
--   Open at T:  opened_at <= T AND (closed_at IS NULL OR closed_at > T).
--
-- A severity change closes a period and opens the next at the same instant.
-- It is neither new nor fixed, so:
--   detected  the period starts with the finding opening or reopening
--             (false: it continues the previous one at another severity).
--   resolved  the period ended with the finding resolving
--             (false: still open, or continued at another severity).
--
-- Ownership: written only by the worker, in the transaction that changes the
-- finding (store.syncFindingPeriods). Archiving a host hides its periods;
-- deleting it deletes them.

BEGIN;

CREATE TABLE finding_periods (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    finding_id  uuid NOT NULL REFERENCES findings(id) ON DELETE CASCADE,
    host_id     uuid NOT NULL REFERENCES hosts(id) ON DELETE CASCADE, -- findings.host_id
    kind        text NOT NULL,                                        -- findings.kind
    severity    text NOT NULL,                                        -- 'unknown' when the finding has none
    opened_at   timestamptz NOT NULL,
    closed_at   timestamptz,                                          -- NULL = open now
    detected    boolean NOT NULL,
    resolved    boolean NOT NULL DEFAULT false,
    CONSTRAINT finding_periods_range_ck CHECK (closed_at IS NULL OR closed_at > opened_at),
    CONSTRAINT finding_periods_resolved_ck CHECK (NOT resolved OR closed_at IS NOT NULL)
);
CREATE UNIQUE INDEX finding_periods_open_uq ON finding_periods (finding_id) WHERE closed_at IS NULL;
CREATE INDEX finding_periods_finding_idx ON finding_periods (finding_id, opened_at DESC);
CREATE INDEX finding_periods_host_idx ON finding_periods (host_id, kind, closed_at);

-- Start the history from what findings still knows: the latest stretch of
-- each, at its current severity.
INSERT INTO finding_periods (finding_id, host_id, kind, severity, opened_at, closed_at, detected, resolved)
SELECT id, host_id, kind, COALESCE(severity, 'unknown'), COALESCE(reopened_at, first_seen_at),
       CASE WHEN status = 'resolved' THEN resolved_at END, true, status = 'resolved'
FROM findings
WHERE kind IN ('vulnerable_package', 'vulnerable_image')
  AND (status = 'open' OR resolved_at > COALESCE(reopened_at, first_seen_at));

COMMIT;
