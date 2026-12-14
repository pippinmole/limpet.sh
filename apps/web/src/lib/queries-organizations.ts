import { pool } from "./db";
import type { Role } from "./roles";

export type Organization = { slug: string; name: string; role: Role };

export async function getOrganizationsFor(userId: string): Promise<Organization[]> {
  const { rows } = await pool.query<Organization>(
    `SELECT w.slug, w.name, m.role FROM workspace_members m
     JOIN workspaces w ON w.id = m.workspace_id
     JOIN users u ON u.id = m.user_id
    WHERE m.user_id = $1 AND u.disabled_at IS NULL
    ORDER BY lower(w.name), w.slug`,
    [userId],
  );

  return rows;
}
