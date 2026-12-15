import type { Db } from "@/lib/db";
import { isUuid } from "@/lib/queries-inventory";
import { ADMIN_ONLY_MESSAGE, canAdminister, isRole, type Role } from "@/lib/roles";
import type { Viewer } from "@/lib/viewer";

import { MEMBER_ERRORS } from "./member-input";

// What every change to memberships and accounts shares (membership.ts,
// accounts.ts). Each runs in one transaction that locks first and decides
// afterwards, so two people acting on each other at once can't both pass.
//
// Lock order, everywhere: user rows by id, then workspace rows by id, then
// memberships. A locked user row also keeps that person from gaining a
// membership (its foreign key needs the row), so which organizations they
// are in can be read once it's held. Roles are read by a later statement,
// which sees what the locks' last holder wrote.

export type Result = { ok: true } | { ok: false; error: string };

export const refuse = (error: string) => ({ ok: false, error }) as const;

export class LastOwnerError extends Error {
  constructor() {
    super(MEMBER_ERRORS.lastOwner);
    this.name = "LastOwnerError";
  }
}

// Commits what change did if it says ok, and undoes it otherwise.
export async function checkedTransaction<T extends { ok: boolean }>(
  db: Db,
  change: () => Promise<T>,
): Promise<T> {
  await db.query("BEGIN");

  try {
    const result = await change();

    await db.query(result.ok ? "COMMIT" : "ROLLBACK");

    return result;
  } catch (err) {
    await db.query("ROLLBACK").catch(() => {});
    throw err;
  }
}

export async function inTransaction(db: Db, change: () => Promise<Result>): Promise<Result> {
  try {
    return await checkedTransaction(db, change);
  } catch (err) {
    if (err instanceof LastOwnerError) return refuse(err.message);

    throw err;
  }
}

export async function lockUsers(db: Db, userIds: string[]): Promise<void> {
  await db.query(`SELECT 1 FROM users WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE`, [
    userIds,
  ]);
}

// The workspaces, and these people's memberships of them. Not FOR UPDATE on
// the workspaces: that would hold up every insert that refers to one.
export async function lockMemberships(
  db: Db,
  workspaceIds: string[],
  userIds: string[],
): Promise<void> {
  await db.query(
    `SELECT 1 FROM workspaces WHERE id = ANY($1::uuid[]) ORDER BY id FOR NO KEY UPDATE`,
    [workspaceIds],
  );
  await db.query(
    `SELECT 1 FROM workspace_members
      WHERE workspace_id = ANY($1::uuid[]) AND user_id = ANY($2::uuid[]) ORDER BY id FOR UPDATE`,
    [workspaceIds, userIds],
  );
}

// An existing account, and its role in one workspace (null: not a member).
export type Standing = { disabled: boolean; role: Role | null };

export async function readStandings(
  db: Db,
  workspaceId: string,
  userIds: string[],
): Promise<Map<string, Standing>> {
  const { rows } = await db.query<{ id: string; disabled: boolean; role: string | null }>(
    `SELECT u.id, u.disabled_at IS NOT NULL AS disabled, m.role
       FROM users u
       LEFT JOIN workspace_members m ON m.user_id = u.id AND m.workspace_id = $1
      WHERE u.id = ANY($2::uuid[])`,
    [workspaceId, userIds],
  );

  return new Map(
    rows.map((r) => [r.id, { disabled: r.disabled, role: isRole(r.role) ? r.role : null }]),
  );
}

// Why the id a request sent can't be anyone the actor manages, or null.
export function targetError(actor: Viewer, userId: unknown): string | null {
  if (typeof userId !== "string" || !isUuid(userId)) return MEMBER_ERRORS.notFound;

  if (userId !== actor.userId) return null;

  return actor.isOwner ? MEMBER_ERRORS.selfOwner : MEMBER_ERRORS.self;
}

// Why this person can't manage anyone in the workspace, or null. From the
// database: the Viewer a caller passes may be out of date by now.
export function actorError(actor: Standing | undefined): string | null {
  return actor && !actor.disabled && actor.role && canAdminister(actor.role)
    ? null
    : ADMIN_ONLY_MESSAGE;
}

// Call after the change, with the workspaces still locked: throws if one of
// them is left without an owner whose account is enabled.
export async function assertEnabledOwnerRemains(db: Db, workspaceIds: string[]): Promise<void> {
  const { rows } = await db.query(
    `SELECT 1 FROM workspaces w
      WHERE w.id = ANY($1::uuid[])
        AND NOT EXISTS (SELECT 1 FROM workspace_members m JOIN users u ON u.id = m.user_id
                         WHERE m.workspace_id = w.id AND m.role = 'owner'
                           AND u.disabled_at IS NULL)
      LIMIT 1`,
    [workspaceIds],
  );

  if (rows.length) throw new LastOwnerError();
}
