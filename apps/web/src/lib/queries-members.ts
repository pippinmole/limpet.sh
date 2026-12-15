import { pool } from "./db";
import type { Role } from "./roles";

// Settings > Members (docs/MEMBERS.md): the people in one organization, with
// their role there, and the accounts in none.
export type AccountRow = {
  id: string;
  username: string | null;
  name: string;
  email: string;
  disabled: boolean;
  mustChangePassword: boolean;
  createdAt: string;
  // Newest session activity (Better Auth refreshes a session's updated_at
  // about daily while it's used), null if never signed in or signed out.
  lastActiveAt: string | null;
};

export type MemberRow = AccountRow & { role: Role };

type DbAccount = {
  id: string;
  username: string | null;
  name: string;
  email: string;
  disabled: boolean;
  must_change_password: boolean;
  created_at: Date;
  last_active_at: Date | null;
};

const ACCOUNT_COLUMNS = `u.id, u.username, u.name, u.email, u.disabled_at IS NOT NULL AS disabled,
            u.must_change_password, u.created_at,
            (SELECT max(s.updated_at) FROM sessions s WHERE s.user_id = u.id) AS last_active_at`;

const toAccount = (r: DbAccount): AccountRow => ({
  id: r.id,
  username: r.username,
  name: r.name,
  email: r.email,
  disabled: r.disabled,
  mustChangePassword: r.must_change_password,
  createdAt: r.created_at.toISOString(),
  lastActiveAt: r.last_active_at?.toISOString() ?? null,
});

export async function getMembers(workspaceId: string): Promise<MemberRow[]> {
  const { rows } = await pool.query<DbAccount & { role: Role }>(
    `SELECT ${ACCOUNT_COLUMNS}, m.role
       FROM workspace_members m
       JOIN users u ON u.id = m.user_id
      WHERE m.workspace_id = $1
      ORDER BY u.created_at, u.id`,
    [workspaceId],
  );

  return rows.map((r) => ({ ...toAccount(r), role: r.role }));
}

// Every account of the install that is in no organization. Only for owners:
// the caller checks.
export async function getAccountsWithoutOrganization(): Promise<AccountRow[]> {
  const { rows } = await pool.query<DbAccount>(
    `SELECT ${ACCOUNT_COLUMNS}
       FROM users u
      WHERE NOT EXISTS (SELECT 1 FROM workspace_members m WHERE m.user_id = u.id)
      ORDER BY u.created_at, u.id`,
  );

  return rows.map(toAccount);
}
