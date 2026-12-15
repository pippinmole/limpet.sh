import type { Db } from "@/lib/db";
import { isHosted } from "@/lib/settings";
import { isRole, type Role } from "@/lib/roles";
import type { Viewer } from "@/lib/viewer";

import { assertMayOwnAnother, OwnerLimitError } from "./manage";
import { MEMBER_ERRORS } from "./member-input";
import {
  actorError,
  assertEnabledOwnerRemains,
  inTransaction,
  lockMemberships,
  lockUsers,
  readStandings,
  refuse,
  type Result,
  targetError,
} from "./transaction";

export { assertEnabledOwnerRemains, LastOwnerError } from "./transaction";

// Who is in an organization, and as what (docs/MEMBERS.md). None of this
// touches the account itself: that's accounts.ts.
//   - Nobody changes their own role or removes themselves as a member
//     (they can leave), so an administrator can't lock themselves out.
//   - Only an owner changes an owner or makes someone one.
//   - An enabled owner always remains.

// Runs change for another member of the actor's organization. newRole is
// the role the change gives, if it gives one.
async function changeMember(
  db: Db,
  actor: Viewer,
  userId: string,
  change: () => Promise<void>,
  newRole?: Role,
): Promise<Result> {
  const invalid = targetError(actor, userId);

  if (invalid) return refuse(invalid);

  return inTransaction(db, async () => {
    const ids = [actor.userId, userId];

    await lockUsers(db, ids);
    await lockMemberships(db, [actor.workspaceId], ids);
    const people = await readStandings(db, actor.workspaceId, ids);
    const me = people.get(actor.userId);
    const error = actorError(me);

    if (error) return refuse(error);

    const targetRole = people.get(userId)?.role;

    if (!targetRole) return refuse(MEMBER_ERRORS.notFound);

    if (me?.role !== "owner" && (targetRole === "owner" || newRole === "owner")) {
      return refuse(MEMBER_ERRORS.ownerOnly);
    }

    if (newRole === "owner" && targetRole !== "owner") {
      try {
        await assertMayOwnAnother(db, userId);
      } catch (error) {
        if (error instanceof OwnerLimitError) return refuse(error.message);

        throw error;
      }
    }

    await change();

    if (targetRole === "owner") await assertEnabledOwnerRemains(db, [actor.workspaceId]);

    return { ok: true };
  });
}

export async function changeRole(
  db: Db,
  actor: Viewer,
  userId: string,
  role: Role,
): Promise<Result> {
  if (!isRole(role)) return refuse(MEMBER_ERRORS.unknownRole);

  return changeMember(
    db,
    actor,
    userId,
    async () => {
      await db.query(
        `UPDATE workspace_members SET role = $3 WHERE workspace_id = $1 AND user_id = $2`,
        [actor.workspaceId, userId, role],
      );
    },
    role,
  );
}

// Ends the membership and what it gave access to: the person's connected
// apps, API tokens and pending invitations to this organization.
async function endMembership(db: Db, workspaceId: string, userId: string): Promise<void> {
  await db.query(`DELETE FROM workspace_members WHERE workspace_id = $1 AND user_id = $2`, [
    workspaceId,
    userId,
  ]);
  await db.query(
    `DELETE FROM workspace_invitations i USING users u
      WHERE i.workspace_id = $1 AND i.status = 'pending'
        AND u.id = $2 AND lower(i.email) = lower(u.email)`,
    [workspaceId, userId],
  );
  // The same order as revokeConsent (settings/integrations/revoke.ts), which
  // locks the consent first: the other way around, revoking an app while its
  // user is removed could deadlock. Access tokens go before the refresh
  // tokens they reference; nothing references a consent.
  await db.query(`DELETE FROM oauth_consents WHERE user_id = $1 AND reference_id = $2`, [
    userId,
    workspaceId,
  ]);
  await db.query(`DELETE FROM oauth_access_tokens WHERE user_id = $1 AND reference_id = $2`, [
    userId,
    workspaceId,
  ]);
  await db.query(`DELETE FROM oauth_refresh_tokens WHERE user_id = $1 AND reference_id = $2`, [
    userId,
    workspaceId,
  ]);
  await db.query(`DELETE FROM api_tokens WHERE user_id = $1 AND workspace_id = $2`, [
    userId,
    workspaceId,
  ]);
}

// Takes someone out of the actor's organization. Their account stays.
export async function removeMember(db: Db, actor: Viewer, userId: string): Promise<Result> {
  return changeMember(db, actor, userId, () => endMembership(db, actor.workspaceId, userId));
}

export async function leaveOrganization(db: Db, viewer: Viewer): Promise<Result> {
  const { userId, workspaceId } = viewer;

  return inTransaction(db, async () => {
    await lockUsers(db, [userId]);
    await lockMemberships(db, [workspaceId], [userId]);
    const me = (await readStandings(db, workspaceId, [userId])).get(userId);

    if (!me?.role || me.disabled) return refuse(MEMBER_ERRORS.notAMember);

    await endMembership(db, workspaceId, userId);

    if (me.role === "owner") await assertEnabledOwnerRemains(db, [workspaceId]);

    return { ok: true };
  });
}

// Usernames are stored in lowercase and can't contain an @, so a login is
// either one or the other.
async function findAccount(
  db: Db,
  login: string,
): Promise<{ id: string; memberships: number } | undefined> {
  const { rows } = await db.query<{ id: string; memberships: number }>(
    `SELECT u.id, (SELECT count(*)::int FROM workspace_members m WHERE m.user_id = u.id) AS memberships
       FROM users u WHERE u.username = $1 OR lower(u.email) = $1`,
    [login.trim().toLowerCase()],
  );

  return rows[0];
}

// Adds someone who already has an account, by username or email, with no
// new password. An account in no organization is the owners' to hand out
// (accounts.ts): an admin could otherwise add it and reset its password.
export async function addExistingAccount(
  db: Db,
  actor: Viewer,
  login: string,
  role: Role,
): Promise<Result> {
  if (isHosted()) return refuse("Invite people by email in hosted mode.");

  if (typeof login !== "string") return refuse(MEMBER_ERRORS.unknownLogin);

  if (!isRole(role)) return refuse(MEMBER_ERRORS.unknownRole);

  return inTransaction(db, async () => {
    const found = await findAccount(db, login);
    const ids = found ? [actor.userId, found.id] : [actor.userId];

    await lockUsers(db, ids);
    await lockMemberships(db, [actor.workspaceId], ids);
    const people = await readStandings(db, actor.workspaceId, ids);
    const me = people.get(actor.userId);
    const error = actorError(me);

    if (error) return refuse(error);

    if (role === "owner" && me?.role !== "owner") return refuse(MEMBER_ERRORS.ownerOnly);

    // Again now that the row is locked: it may have changed or gone.
    const account = found && (await findAccount(db, login));

    if (!account || account.id !== found.id) return refuse(MEMBER_ERRORS.unknownLogin);

    if (people.get(account.id)?.role) return refuse(MEMBER_ERRORS.alreadyMember);

    if (role === "owner") await assertMayOwnAnother(db, account.id);

    if (account.memberships === 0 && me?.role !== "owner") {
      return refuse(MEMBER_ERRORS.noOrganization);
    }

    await db.query(
      `INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, $3)`,
      [actor.workspaceId, account.id, role],
    );

    return { ok: true };
  });
}
