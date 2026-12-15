import { isAPIError } from "better-auth/api";

import { asAdminAccountCreation, authServer } from "@/lib/auth";
import type { Db } from "@/lib/db";
import type { Account, Viewer } from "@/lib/viewer";
import { isHosted } from "@/lib/settings";

import { type CleanMember, MEMBER_ERRORS, validatePassword } from "./member-input";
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

// Accounts: creating one, resetting its password, disabling and deleting it
// (docs/MEMBERS.md). An account can be in several organizations, so whoever
// controls it reaches all of them. Only someone who runs every one of them
// may.

const selfServiceOnly = "People manage their own accounts in hosted mode.";

// Whether actor may manage target's account: the actor is an owner or admin
// of every organization the target is in, and an owner of every one the
// target owns. An account in no organization needs an owner of some
// organization. Never your own. Only holds while the rows are locked.
export async function mayManageAccount(
  db: Db,
  actorId: string,
  targetId: string,
): Promise<boolean> {
  if (isHosted()) return false;

  const { rows } = await db.query<{ may: boolean }>(
    `SELECT CASE
              WHEN EXISTS (SELECT 1 FROM workspace_members WHERE user_id = t.id)
              THEN NOT EXISTS (
                SELECT 1 FROM workspace_members theirs
                  LEFT JOIN workspace_members mine
                    ON mine.workspace_id = theirs.workspace_id AND mine.user_id = a.id
                 WHERE theirs.user_id = t.id
                   AND NOT coalesce(mine.role = 'owner'
                                    OR (mine.role = 'admin' AND theirs.role <> 'owner'), false))
              ELSE EXISTS (SELECT 1 FROM workspace_members WHERE user_id = a.id AND role = 'owner')
            END AS may
       FROM users a, users t
      WHERE a.id = $1 AND t.id = $2 AND a.id <> t.id AND a.disabled_at IS NULL`,
    [actorId, targetId],
  );

  return rows[0]?.may ?? false;
}

// Runs change for an account the actor may manage: a member of the actor's
// organization or, for its owners, an account in no organization.
async function changeAccount(
  db: Db,
  actor: Viewer,
  userId: string,
  change: () => Promise<void>,
): Promise<Result> {
  if (isHosted()) return refuse(selfServiceOnly);

  const invalid = targetError(actor, userId);

  if (invalid) return refuse(invalid);

  const memberships = async () => {
    const { rows } = await db.query<{ workspace_id: string; role: string }>(
      `SELECT workspace_id, role FROM workspace_members WHERE user_id = $1`,
      [userId],
    );

    return rows;
  };

  return inTransaction(db, async () => {
    const ids = [actor.userId, userId];

    await lockUsers(db, ids);
    // The change reaches every organization the account is in. The locked
    // user row keeps new ones from appearing.
    const affected = (await memberships()).map((m) => m.workspace_id);

    await lockMemberships(db, affected, ids);
    const people = await readStandings(db, actor.workspaceId, ids);
    const me = people.get(actor.userId);
    const error = actorError(me);

    if (error) return refuse(error);

    const target = people.get(userId);
    const theirs = await memberships();

    if (!target || (!target.role && theirs.length > 0)) return refuse(MEMBER_ERRORS.notFound);

    if (me?.role !== "owner") {
      if (!target.role) return refuse(MEMBER_ERRORS.noOrganization);

      if (target.role === "owner") return refuse(MEMBER_ERRORS.ownerOnly);
    }

    if (!(await mayManageAccount(db, actor.userId, userId))) {
      return refuse(MEMBER_ERRORS.sharedAccount);
    }

    await change();
    // Only an owner can leave an organization without one.
    const owned = theirs.filter((m) => m.role === "owner").map((m) => m.workspace_id);

    await assertEnabledOwnerRemains(db, owned);

    return { ok: true };
  });
}

// Sets a new temporary password: the person must change it at next sign-in,
// and every session they have is signed out now.
export async function resetPassword(
  db: Db,
  actor: Viewer,
  userId: string,
  password: string,
): Promise<Result> {
  if (isHosted()) return refuse(selfServiceOnly);

  const invalid = validatePassword(password);

  if (invalid) return refuse(invalid);

  const hash = await (await authServer.$context).password.hash(password);

  return changeAccount(db, actor, userId, async () => {
    const { rows } = await db.query(
      `UPDATE accounts SET password = $2, updated_at = now()
        WHERE user_id = $1 AND provider_id = 'credential' RETURNING id`,
      [userId, hash],
    );

    if (rows.length === 0) {
      await db.query(
        `INSERT INTO accounts (user_id, account_id, provider_id, password)
         VALUES ($1, $1::text, 'credential', $2)`,
        [userId, hash],
      );
    }

    await db.query(
      `UPDATE users SET must_change_password = true, updated_at = now() WHERE id = $1`,
      [userId],
    );
    await db.query(`DELETE FROM sessions WHERE user_id = $1`, [userId]);
  });
}

// Disabled: can't sign in (lib/auth.ts refuses new sessions) and is signed
// out everywhere now. Enabling undoes it.
export async function setAccountDisabled(
  db: Db,
  actor: Viewer,
  userId: string,
  disabled: boolean,
): Promise<Result> {
  return changeAccount(db, actor, userId, async () => {
    await db.query(
      `UPDATE users SET disabled_at = CASE WHEN $2 THEN COALESCE(disabled_at, now()) END,
                        updated_at = now()
        WHERE id = $1`,
      [userId, disabled],
    );

    if (disabled) await db.query(`DELETE FROM sessions WHERE user_id = $1`, [userId]);
  });
}

// Sessions, password, memberships, connected apps and API tokens go with
// the account. What it set up stays: that belongs to the organization, and
// tokens and agents just lose their created_by / enrolled_by.
export async function deleteAccount(db: Db, actor: Viewer, userId: string): Promise<Result> {
  return changeAccount(db, actor, userId, async () => {
    await db.query(`DELETE FROM users WHERE id = $1`, [userId]);
  });
}

export type CreateAccountResult =
  | { ok: true }
  | { ok: false; error: string; fieldErrors?: Record<string, string> };

const refuseField = (field: string, error: string): CreateAccountResult => ({
  ok: false,
  error,
  fieldErrors: { [field]: error },
});

// Creates an account with a temporary password, as a member of the actor's
// organization. The person must pick their own password at first sign-in.
export async function createAccount(
  db: Db,
  actor: Viewer,
  member: CleanMember,
): Promise<CreateAccountResult> {
  if (isHosted()) return refuse(selfServiceOnly);

  if (member.role === "owner" && !actor.isOwner) return refuse(MEMBER_ERRORS.ownerOnly);

  let userId: string;

  try {
    // Better Auth's own sign-up (username plugin checks, password hashing,
    // credential account), allowed past the closed sign-up by
    // asAdminAccountCreation. No headers: nothing is signed in. It commits
    // on a connection of its own, so a failure below has to undo it.
    const res = await asAdminAccountCreation(() =>
      authServer.api.signUpEmail({
        body: {
          email: member.email,
          password: member.password,
          name: member.name || member.username,
          username: member.username,
        },
      }),
    );

    userId = res.user.id;
  } catch (err) {
    if (!isAPIError(err)) throw err;

    const code = err.body?.code ?? "";
    const field = code.startsWith("USERNAME") || code === "INVALID_USERNAME" ? "username" : "email";

    return refuseField(field, MEMBER_ERRORS.signUp[code] ?? "Could not create the account.");
  }

  let result: Result;

  try {
    result = await addCreatedAccount(db, actor, userId, member);
  } catch (err) {
    await undoCreation(db, userId);
    throw err;
  }

  if (!result.ok) {
    if (result.error === MEMBER_ERRORS.emailTaken) return refuseField("email", result.error);

    await undoCreation(db, userId);
  }

  return result;
}

async function addCreatedAccount(
  db: Db,
  actor: Viewer,
  userId: string,
  member: CleanMember,
): Promise<Result> {
  return inTransaction(db, async () => {
    const ids = [actor.userId, userId];

    await lockUsers(db, ids);
    await lockMemberships(db, [actor.workspaceId], ids);
    const people = await readStandings(db, actor.workspaceId, ids);
    const me = people.get(actor.userId);
    const error = actorError(me);

    if (error) return refuse(error);

    if (isHosted()) return refuse(selfServiceOnly);

    if (member.role === "owner" && me?.role !== "owner") return refuse(MEMBER_ERRORS.ownerOnly);

    // For an email in use, Better Auth answers with a made-up user instead
    // of an error (autoSignIn is off), so there is no account to add.
    if (!people.has(userId)) return refuse(MEMBER_ERRORS.emailTaken);

    await db.query(
      `UPDATE users SET must_change_password = true, updated_at = now() WHERE id = $1`,
      [userId],
    );
    await db.query(
      `INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, $3)`,
      [actor.workspaceId, userId, member.role],
    );

    return { ok: true };
  });
}

// Logs rather than throws, so the caller still reports why it had to undo.
// An account left over shows up for owners under Accounts in no organization.
async function undoCreation(db: Db, userId: string): Promise<void> {
  try {
    await db.query(`DELETE FROM users WHERE id = $1`, [userId]);
  } catch (err) {
    console.error("members: could not delete an account left without a membership", userId, err);
  }
}

// A self-delete spans every membership. After locking the user, take the
// organization locks in the same order as membership and account changes.
// Re-read owners only after those locks have been granted.
export async function deleteOwnAccount(
  db: Db,
  account: Account,
): Promise<{ ok: true } | { ok: false; error: string; solelyOwned: string[] }> {
  const { userId } = account;

  await db.query("BEGIN");

  try {
    await lockUsers(db, [userId]);
    const { rows } = await db.query<{ workspace_id: string }>(
      "SELECT workspace_id FROM workspace_members WHERE user_id=$1",
      [userId],
    );

    await lockMemberships(
      db,
      rows.map((row) => row.workspace_id),
      [userId],
    );
    const owned = await db.query<{ name: string }>(
      `SELECT w.name FROM workspace_members me
         JOIN workspaces w ON w.id = me.workspace_id
        WHERE me.user_id = $1 AND me.role = 'owner' AND NOT EXISTS (
          SELECT 1 FROM workspace_members other JOIN users u ON other.user_id = u.id
           WHERE other.workspace_id = w.id AND other.user_id <> $1
             AND other.role = 'owner' AND u.disabled_at IS NULL)
        ORDER BY lower(w.name), w.id`,
      [userId],
    );

    if (owned.rows.length) {
      await db.query("ROLLBACK");

      return {
        ok: false,
        error: "Make someone else an owner or delete these organizations first.",
        solelyOwned: owned.rows.map((row) => row.name),
      };
    }

    const deleted = await db.query(
      "DELETE FROM users WHERE id=$1 AND disabled_at IS NULL AND NOT must_change_password RETURNING id",
      [userId],
    );

    if (!deleted.rows.length) {
      await db.query("ROLLBACK");

      return { ok: false, error: "Sign in again to delete this account.", solelyOwned: [] };
    }

    await db.query(
      "DELETE FROM verifications WHERE (identifier LIKE 'reset-password:%' AND value=$1) OR identifier LIKE 'change-email:'||$1||':%'",
      [userId],
    );
    await db.query("COMMIT");

    return { ok: true };
  } catch (err) {
    await db.query("ROLLBACK").catch(() => {});
    throw err;
  }
}
