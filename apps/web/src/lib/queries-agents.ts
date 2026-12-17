import { pool } from "./db";
import { AGENT_STATUS_SQL, type AgentStatus } from "./queries";

// The agents of a workspace and the hosts each one reads, in three queries
// whatever the page size (the MCP tool list_agents): the page of agents, then
// their assignments and their refusals, each for the page's agents only. Scoped
// by agents.workspace_id, with hosts joined on the same workspace. Archived
// hosts are included and say so. Nothing here reads a credential, a key or a
// key's hash: the columns are chosen one by one, and a test checks the tool's
// output for them.

export const AGENT_MODES = ["local", "ssh", "winrm"] as const;
export type AgentMode = (typeof AGENT_MODES)[number];

export const REFUSAL_REASONS = ["too_large", "host_limit", "host_archived"] as const;
export type RefusalReason = (typeof REFUSAL_REASONS)[number];

export type AgentsQuery = {
  // Text in the agent's name, in the name or label of a host it reads, or in the
  // hostname of a push the server refused, ignoring case.
  query: string | null;
  status: AgentStatus | null;
  limit: number;
  offset: number;
};

export type AgentListHost = {
  hostId: string;
  hostname: string;
  label: string | null;
  mode: AgentMode;
  enabled: boolean;
  archived: boolean;
  // The last snapshot this agent sent for the host; null when it has sent none.
  lastCollectedAt: string | null;
  // The agent's last connection attempt with an SSH host; null when it never
  // reported one.
  lastAttemptAt: string | null;
  // The agent's last connection problem with an SSH host (a code the agent
  // reports, and the text it sent with it). Null when there is none. The
  // text is as sent: the tool removes key material from it.
  errorCode: string | null;
  error: string | null;
  // A host key the user hasn't confirmed, or one that changed: collection
  // waits for the user to confirm it. Only whether there is one, never the key.
  hostKeyPending: boolean;
  // Collectors that failed in this agent's newest snapshot of the host, with
  // the error each reported. Null when that snapshot has no collector status
  // (an older agent) or there is no snapshot at all.
  collectorErrors: { collector: string; error: string | null }[] | null;
  // Collectors the agent skipped in that snapshot, with the reason it gave.
  // Null under the same condition as collectorErrors.
  collectorsSkipped: { collector: string; reason: string | null }[] | null;
};

export type AgentListRefusal = {
  reason: RefusalReason;
  // The host the refusal was for, when it is still assigned to the agent.
  host: { hostId: string; hostname: string; label: string | null; archived: boolean } | null;
  // The hostname the agent sent with the refused push.
  hostname: string | null;
  refusedAt: string;
};

export type AgentListRow = {
  id: string;
  name: string;
  agentVersion: string | null;
  platform: string | null;
  pushIntervalSeconds: number | null;
  lastSeenAt: string | null;
  revokedAt: string | null;
  status: AgentStatus;
  hosts: AgentListHost[];
  refusals: AgentListRefusal[];
};

type PageRow = {
  id: string;
  name: string;
  agent_version: string | null;
  platform: string | null;
  push_interval_seconds: number | null;
  last_seen_at: Date | null;
  revoked_at: Date | null;
  status: AgentStatus;
  total: string;
};

type HostRow = {
  agent_id: string;
  host_id: string;
  hostname: string;
  label: string | null;
  mode: AgentMode;
  enabled: boolean;
  archived_at: Date | null;
  last_collected_at: Date | null;
  last_attempt_at: Date | null;
  last_error_code: string | null;
  last_error: string | null;
  key_pending: boolean;
  collector_status: Record<string, { status?: string; error?: string; reason?: string }> | null;
};

type RefusalRow = {
  agent_id: string;
  reason: RefusalReason;
  hostname: string | null;
  refused_at: Date;
  host_id: string | null;
  host_hostname: string | null;
  host_label: string | null;
  host_archived_at: Date | null;
};

const iso = (d: Date | null) => (d ? d.toISOString() : null);

// A collector that didn't succeed. "skipped" is not an error: the collector
// doesn't apply to the host, or it is turned off. Those are skippedOf's.
function collectorErrorsOf(status: HostRow["collector_status"]): AgentListHost["collectorErrors"] {
  if (status === null || typeof status !== "object") return null;

  return Object.entries(status)
    .filter(([, s]) => s && s.status !== "ok" && s.status !== "skipped")
    .map(([collector, s]) => ({
      collector,
      error: typeof s?.error === "string" ? s.error : null,
    }));
}

function skippedOf(status: HostRow["collector_status"]): AgentListHost["collectorsSkipped"] {
  if (status === null || typeof status !== "object") return null;

  return Object.entries(status)
    .filter(([, s]) => s?.status === "skipped")
    .map(([collector, s]) => ({
      collector,
      reason: typeof s?.reason === "string" ? s.reason : null,
    }));
}

// $1 workspace, $2 text, $3 status, $4 limit, $5 offset.
export async function getAgents(
  workspaceId: string,
  q: AgentsQuery,
): Promise<{ rows: AgentListRow[]; total: number }> {
  const { rows: page } = await pool.query<PageRow>(
    `WITH base AS (
       SELECT a.id, a.name, a.agent_version, a.platform, a.push_interval_seconds,
              a.last_seen_at, a.revoked_at, ${AGENT_STATUS_SQL} AS status
       FROM agents a
       WHERE a.workspace_id = $1
         AND ($2::text IS NULL
              OR position(lower($2) IN lower(a.name)) > 0
              OR EXISTS (
                SELECT 1 FROM agent_hosts ah
                JOIN hosts h ON h.id = ah.host_id AND h.workspace_id = a.workspace_id
                WHERE ah.agent_id = a.id
                  AND position(lower($2) IN lower(concat_ws(chr(1), h.hostname, h.label))) > 0)
              -- A refused push's hostname is what the agent called the host.
              OR EXISTS (
                SELECT 1 FROM agent_refusals r
                WHERE r.agent_id = a.id AND position(lower($2) IN lower(r.hostname)) > 0))
     )
     SELECT id, name, agent_version, platform, push_interval_seconds, last_seen_at, revoked_at,
            status, count(*) OVER () AS total
     FROM base
     WHERE ($3::text IS NULL OR status = $3::text)
     ORDER BY revoked_at IS NOT NULL, lower(name), id
     LIMIT $4 OFFSET $5`,
    [workspaceId, q.query, q.status, q.limit, q.offset],
  );

  const ids = page.map((r) => r.id);
  const [{ rows: hosts }, { rows: refusals }] = ids.length
    ? await Promise.all([
        // Every assignment of the page's agents, each with its host of this
        // workspace, and the newest snapshot that agent sent for the host.
        pool.query<HostRow>(
          `SELECT ah.agent_id, h.id AS host_id, h.hostname, h.label, ah.mode, ah.enabled,
                  h.archived_at, ah.last_collected_at, ah.last_attempt_at, ah.last_error_code,
                  ah.last_error,
                  ah.host_key_pending IS NOT NULL AS key_pending, s.collector_status
           FROM agent_hosts ah
           JOIN agents a ON a.id = ah.agent_id AND a.workspace_id = $1
           JOIN hosts h ON h.id = ah.host_id AND h.workspace_id = a.workspace_id
           LEFT JOIN LATERAL (
             SELECT sn.collector_status
             FROM snapshots sn
             WHERE sn.host_id = h.id AND sn.agent_id = ah.agent_id
             ORDER BY sn.collected_at DESC
             LIMIT 1
           ) s ON true
           WHERE ah.agent_id = ANY($2::uuid[])
           ORDER BY ah.agent_id, lower(coalesce(h.label, h.hostname)), h.id`,
          [workspaceId, ids],
        ),
        // Refusals of the page's agents, revoked ones too. The host is the one
        // assigned under the refused target, when there still is one.
        pool.query<RefusalRow>(
          `SELECT r.agent_id, r.reason, r.hostname, r.refused_at,
                  h.id AS host_id, h.hostname AS host_hostname, h.label AS host_label,
                  h.archived_at AS host_archived_at
           FROM agent_refusals r
           JOIN agents a ON a.id = r.agent_id AND a.workspace_id = $1
           LEFT JOIN agent_hosts ah ON ah.agent_id = a.id AND ah.target_ref = r.target_ref
           LEFT JOIN hosts h ON h.id = ah.host_id AND h.workspace_id = a.workspace_id
           WHERE r.agent_id = ANY($2::uuid[])
           ORDER BY r.agent_id, r.refused_at DESC, r.target_ref`,
          [workspaceId, ids],
        ),
      ])
    : [{ rows: [] as HostRow[] }, { rows: [] as RefusalRow[] }];

  const byAgent = new Map<string, AgentListRow>(
    page.map((r) => [
      r.id,
      {
        id: r.id,
        name: r.name,
        agentVersion: r.agent_version,
        platform: r.platform,
        pushIntervalSeconds: r.push_interval_seconds,
        lastSeenAt: iso(r.last_seen_at),
        revokedAt: iso(r.revoked_at),
        status: r.status,
        hosts: [],
        refusals: [],
      },
    ]),
  );

  for (const h of hosts)
    byAgent.get(h.agent_id)?.hosts.push({
      hostId: h.host_id,
      hostname: h.hostname,
      label: h.label,
      mode: h.mode,
      enabled: h.enabled,
      archived: h.archived_at !== null,
      lastCollectedAt: iso(h.last_collected_at),
      lastAttemptAt: iso(h.last_attempt_at),
      errorCode: h.last_error_code,
      error: h.last_error,
      hostKeyPending: h.key_pending,
      collectorErrors: collectorErrorsOf(h.collector_status),
      collectorsSkipped: skippedOf(h.collector_status),
    });

  for (const r of refusals)
    byAgent.get(r.agent_id)?.refusals.push({
      reason: r.reason,
      host:
        r.host_id === null || r.host_hostname === null
          ? null
          : {
              hostId: r.host_id,
              hostname: r.host_hostname,
              label: r.host_label,
              archived: r.host_archived_at !== null,
            },
      hostname: r.hostname,
      refusedAt: r.refused_at.toISOString(),
    });

  return {
    rows: page.map((r) => byAgent.get(r.id)!),
    total: page.length ? Number(page[0].total) : 0,
  };
}
