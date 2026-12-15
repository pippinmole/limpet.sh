import { pool } from "@/lib/db";

type HostUsage = { used: number; limit: number | null };

export async function getHostUsage(workspaceId: string): Promise<HostUsage> {
  const { rows } = await pool.query<HostUsage>(
    `SELECT w.host_limit AS "limit", count(h.id)::int AS used
     FROM workspaces w
     LEFT JOIN hosts h ON h.workspace_id = w.id AND h.archived_at IS NULL AND h.merged_into IS NULL
     WHERE w.id = $1 GROUP BY w.id`,
    [workspaceId],
  );

  if (!rows[0]) throw new Error("Organization not found.");

  return rows[0];
}

export function hostLimitMessage({ used, limit }: HostUsage): string | null {
  if (limit === null || used < limit) return null;

  return `This organization has ${used} of ${limit} servers. Archive or delete one to add another.`;
}

export type Refusal = {
  agentName: string;
  hostname: string | null;
  reason: "too_large" | "host_limit" | "host_archived";
  refusedAt: Date;
};

// An oversized snapshot can't supply its hostname. Use the last known
// assignment if one exists, and ignore SSH targets since removed.
export async function getRefusals(workspaceId: string): Promise<Refusal[]> {
  const { rows } = await pool.query<Refusal>(
    `SELECT a.name AS "agentName", coalesce(r.hostname, h.hostname) AS hostname,
            r.reason, r.refused_at AS "refusedAt"
     FROM agent_refusals r
     JOIN agents a ON a.id = r.agent_id
     LEFT JOIN agent_hosts ah ON ah.agent_id = a.id AND ah.target_ref = r.target_ref
     LEFT JOIN hosts h ON h.id = ah.host_id AND h.workspace_id = a.workspace_id
     WHERE a.workspace_id = $1 AND a.revoked_at IS NULL
       AND (r.target_ref = 'local' OR h.id IS NOT NULL)
     ORDER BY r.refused_at DESC`,
    [workspaceId],
  );

  return rows;
}
