"use server";

import { randomBytes } from "crypto";
import { releaseVersion, resolveAgentImage } from "@/lib/agent-image";
import { getHostUsage, hostLimitMessage } from "@/lib/queries-limits";
import { ForbiddenError, orRefusal, requireAdmin } from "@/lib/viewer";
import { pool } from "@/lib/db";

// enrollment_tokens is a Next.js-owned table (user-settings-shaped, not
// agent-protocol logic), so this writes directly rather than calling Go.
// agentName (optional) becomes agents.name at enrollment; without it the
// server names the agent after the enrolling hostname.
export async function createEnrollmentToken(
  org: string,
  agentName?: string | null,
): Promise<string> {
  const result = await issueEnrollmentToken(org, agentName);

  if (!result.ok) throw new ForbiddenError(result.error);

  return result.token;
}

// createEnrollmentToken plus the database's issue time, which
// getEnrollmentStatus takes (so browser clock skew doesn't matter), and
// the agent version and image shown in the install dialog (lib/agent-image.ts,
// resolved here on the server, whose environment has them).
export async function issueEnrollmentToken(
  org: string,
  agentName?: string | null,
): Promise<
  | {
      ok: true;
      token: string;
      issuedAt: string;
      agentVersion: string | null;
      agentImage: string;
    }
  | { ok: false; error: string }
> {
  const viewer = await orRefusal(requireAdmin(org));

  if ("ok" in viewer) return viewer;

  const { userId, workspaceId } = viewer;

  const name = typeof agentName === "string" ? agentName.trim().slice(0, 100) : "";
  const token = randomBytes(24).toString("base64url");
  const { rows } = await pool.query<{ created_at: Date }>(
    `INSERT INTO enrollment_tokens (token, workspace_id, created_by, expires_at, agent_name)
     SELECT $1, $2, $3, now() + interval '1 hour', $4
     WHERE workspace_has_host_slot($2)
     RETURNING created_at`,
    [token, workspaceId, userId, name || null],
  );

  if (!rows.length) {
    const error = hostLimitMessage(await getHostUsage(workspaceId));

    return { ok: false, error: error ?? "Server limit changed. Please try again." };
  }

  return {
    ok: true,
    token,
    issuedAt: rows[0].created_at.toISOString(),
    agentVersion: releaseVersion(),
    agentImage: resolveAgentImage(),
  };
}

export type EnrollmentStatus =
  | { state: "waiting" }
  | { state: "enrolled"; agentName: string }
  | { state: "reporting"; agentName: string; hostId: string; hostname: string }
  | { state: "expired" };

// Progress of a token from createEnrollmentToken, polled by the install
// panel. The server deletes the token when an agent enrolls with it
// (store.EnrollAgent), so: token row still there = waiting (or expired);
// gone = the user's first agent created since the token was issued, and
// "reporting" once that agent's first push created its host. `issuedAt` is
// issueEnrollmentToken's; it only narrows the search among the user's own
// agents.
export async function getEnrollmentStatus(
  org: string,
  token: string,
  issuedAt: string,
): Promise<EnrollmentStatus> {
  const { workspaceId } = await requireAdmin(org);
  const since = new Date(issuedAt);

  if (typeof token !== "string" || Number.isNaN(since.getTime())) return { state: "expired" };

  const { rows: pending } = await pool.query<{ expired: boolean }>(
    `SELECT expires_at <= now() AS expired FROM enrollment_tokens
     WHERE token = $1 AND workspace_id = $2`,
    [token, workspaceId],
  );

  if (pending[0]) return pending[0].expired ? { state: "expired" } : { state: "waiting" };

  const { rows } = await pool.query<{
    name: string;
    host_id: string | null;
    hostname: string | null;
  }>(
    `SELECT a.name, h.id AS host_id, coalesce(h.label, h.hostname) AS hostname
     FROM agents a
     LEFT JOIN LATERAL (
       SELECT hh.id, hh.label, hh.hostname
       FROM agent_hosts ah
       JOIN hosts hh ON hh.id = ah.host_id AND hh.workspace_id = a.workspace_id
       WHERE ah.agent_id = a.id
       ORDER BY ah.mode <> 'local', ah.created_at
       LIMIT 1
     ) h ON true
     WHERE a.workspace_id = $1 AND a.created_at >= $2::timestamptz
     ORDER BY a.created_at
     LIMIT 1`,
    [workspaceId, since.toISOString()],
  );
  const a = rows[0];

  // Token gone and no agent: pruned after expiring.
  if (!a) return { state: "expired" };

  if (a.host_id && a.hostname) {
    return { state: "reporting", agentName: a.name, hostId: a.host_id, hostname: a.hostname };
  }

  return { state: "enrolled", agentName: a.name };
}
