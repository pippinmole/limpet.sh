import { pool } from "./db";

// The local accounts of a workspace's hosts in one query (the MCP tool
// list_host_users): the open rows of host_users, with the host. These are the
// hosts' Linux accounts (from /etc/passwd and /etc/group), not members of the
// organization. Scoped by hosts.workspace_id on the join's host, not per
// host. admin (uid 0, or in sudo, wheel, adm or admin) and login_shell are
// stored by the agent, so they are never unknown; no password, key or lock
// is collected.

export type UserListRow = {
  hostId: string;
  hostname: string;
  label: string | null;
  name: string;
  uid: number;
  gid: number;
  home: string | null;
  shell: string | null;
  // The groups the account belongs to, primary group first.
  groups: string[];
  loginShell: boolean;
  admin: boolean;
  // When this account was first seen exactly like this: a change to any of
  // its columns starts it over.
  firstSeenAt: string;
};

export type UsersQuery = {
  // Only this host, archived or not; otherwise every active host.
  hostId: string | null;
  // Case-insensitive text in the account's name or in one of its groups.
  query: string | null;
  adminOnly: boolean;
  loginOnly: boolean;
  limit: number;
  offset: number;
};

// $1 workspace, $2 host, $3 text, $4 admin only, $5 login shell only. The
// flags are never null, so the NOT forms are plain booleans.
export async function getHostUserList(workspaceId: string, q: UsersQuery) {
  const { rows } = await pool.query<{
    host_id: string;
    hostname: string;
    label: string | null;
    name: string;
    uid: string;
    gid: string;
    home: string | null;
    shell: string | null;
    groups: string[];
    login_shell: boolean;
    admin: boolean;
    first_seen_at: Date;
    total: string;
  }>(
    `WITH h AS (
       SELECT id, hostname, label FROM hosts
       WHERE workspace_id = $1
         AND CASE WHEN $2::uuid IS NULL THEN archived_at IS NULL ELSE id = $2 END
     )
     SELECT h.id AS host_id, h.hostname, h.label, u.name, u.uid, u.gid, u.home, u.shell,
            u.groups, u.login_shell, u.admin, u.first_seen_at,
            count(*) OVER () AS total
     FROM h
     JOIN host_users u ON u.host_id = h.id AND u.removed_at IS NULL
     WHERE ($3::text IS NULL
            OR position(lower($3) IN lower(concat_ws(chr(1), u.name, array_to_string(u.groups, chr(1))))) > 0)
       AND (NOT $4::boolean OR u.admin)
       AND (NOT $5::boolean OR u.login_shell)
     ORDER BY lower(u.name), lower(coalesce(h.label, h.hostname)), h.id, u.row_key
     LIMIT $6 OFFSET $7`,
    [workspaceId, q.hostId, q.query, q.adminOnly, q.loginOnly, q.limit, q.offset],
  );

  return {
    rows: rows.map((r): UserListRow => ({
      hostId: r.host_id,
      hostname: r.hostname,
      label: r.label,
      name: r.name,
      uid: Number(r.uid),
      gid: Number(r.gid),
      home: r.home,
      shell: r.shell,
      groups: r.groups,
      loginShell: r.login_shell,
      admin: r.admin,
      firstSeenAt: r.first_seen_at.toISOString(),
    })),
    total: rows.length ? Number(rows[0].total) : 0,
  };
}
