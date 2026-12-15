import { AsyncLocalStorage } from "node:async_hooks";
import { isHosted } from "./settings";
import { pool } from "./db";

// Pin the choice for the entire continuation, including the provider's
// second consent lookup. Another tab can change the session between reads.
export const oauthChoice = new AsyncLocalStorage<string>();

export async function oauthOrganizations(userId: string) {
  const { rows } = await pool.query<{ id: string; name: string; slug: string }>(
    `SELECT w.id,w.name,w.slug FROM workspace_members m
 JOIN workspaces w ON w.id=m.workspace_id JOIN users u ON u.id=m.user_id
 WHERE m.user_id=$1 AND u.disabled_at IS NULL AND w.suspended_at IS NULL
   AND (NOT $2::boolean OR u.email_verified) ORDER BY w.name,w.slug`,
    [userId, isHosted()],
  );

  return rows;
}

export async function selectedOrganization(userId: string, activeId: unknown) {
  const orgs = await oauthOrganizations(userId);

  return orgs.length === 1 ? orgs[0] : orgs.find((org) => org.id === activeId);
}
