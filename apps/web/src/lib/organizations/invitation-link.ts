import { pool } from "@/lib/db";
import { isUuid } from "@/lib/queries-inventory";
import { safeNext } from "@/lib/safe-next";
import type { Role } from "@/lib/roles";

export function invitationIdFromNext(value: unknown) {
  const path = safeNext(value);

  if (!path?.startsWith("/invite/")) return null;

  const id = path.slice("/invite/".length);

  return isUuid(id) ? id : null;
}

// The opaque link is the only handle before a user is known. Never return
// the recipient's address to a visitor opening the link.
export async function invitationLink(id: string, email?: string) {
  if (typeof id !== "string" || !isUuid(id)) return null;

  const { rows } = await pool.query<{ matches: boolean; organization: string; role: Role }>(
    `SELECT lower(i.email) = lower($2) AS matches, w.name AS organization, i.role
       FROM workspace_invitations i JOIN workspaces w ON w.id = i.workspace_id
      WHERE i.id = $1 AND i.status = 'pending' AND i.expires_at > now()
        AND i.role IN ('member', 'admin', 'owner')`,
    [id, email ?? ""],
  );

  return rows[0] ?? null;
}
