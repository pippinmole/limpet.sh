import { isAPIError } from "better-auth/api";
import { headers } from "next/headers";
import type { PoolClient } from "pg";
import { z } from "zod";

import {
  authServer,
  creatingInvitation,
  MAX_PENDING_INVITATIONS,
  sendInvitation,
} from "@/lib/auth";
import { type Db, pool } from "@/lib/db";
import { attempt, THROTTLED } from "@/lib/throttle";
import { emailConfigured } from "@/lib/email";
import { isUuid } from "@/lib/queries-inventory";
import { isRole, type Role } from "@/lib/roles";
import type { Account, Viewer } from "@/lib/viewer";

import { assertMayOwnAnother, OwnerLimitError } from "./manage";
import { MEMBER_ERRORS } from "./member-input";
import {
  actorError,
  checkedTransaction,
  inTransaction,
  lockMemberships,
  lockUsers,
  readStandings,
  refuse,
  type Result,
} from "./transaction";

export { MAX_PENDING_INVITATIONS };

const NO_EMAIL = "Email is not configured.";
const NOT_FOUND = "Invitation not found.";
const FULL = `This organization already has ${MAX_PENDING_INVITATIONS} pending invitations. Cancel one first.`;

export type InvitationRow = { id: string; email: string; role: Role; expiresAt: Date };

export async function getInvitations(workspaceId: string): Promise<InvitationRow[]> {
  const { rows } = await pool.query<InvitationRow>(
    `SELECT id, email, role, expires_at AS "expiresAt" FROM workspace_invitations
      WHERE workspace_id = $1 AND status = 'pending' ORDER BY created_at DESC`,
    [workspaceId],
  );

  return rows;
}

// Serialize all invitation writes, including the plugin's count and insert.
// Check the actor again once their membership is locked.
function manage(db: Db, actor: Viewer, change: (owner: boolean) => Promise<Result>) {
  return inTransaction(db, async () => {
    const ids = [actor.userId];

    await lockUsers(db, ids);
    await lockMemberships(db, [actor.workspaceId], ids);
    const me = (await readStandings(db, actor.workspaceId, ids)).get(actor.userId);
    const denied = actorError(me);

    if (denied) return refuse(denied);

    return change(me?.role === "owner");
  });
}

async function alreadyMember(db: Db, workspaceId: string, email: string) {
  const { rows } = await db.query(
    `SELECT 1 FROM users u JOIN workspace_members m ON m.user_id = u.id
      WHERE m.workspace_id = $1 AND lower(u.email) = lower($2)`,
    [workspaceId, email],
  );

  return rows.length > 0;
}

// Count only live invitations. The plugin also checks the limit but its
// adapter can page pending rows before filtering out expired links.
async function atCapacity(db: Db, workspaceId: string, renewing?: string) {
  const { rows } = await db.query(
    `SELECT 1 FROM workspace_invitations
      WHERE workspace_id = $1 AND id IS DISTINCT FROM $2 AND status = 'pending' AND expires_at > now()
      OFFSET $3 LIMIT 1`,
    [workspaceId, renewing ?? null, MAX_PENDING_INVITATIONS - 1],
  );

  return rows.length > 0;
}

export async function inviteMember(
  db: PoolClient,
  actor: Viewer,
  input: { email: string; role: Role },
): Promise<Result> {
  if (!isRole(input?.role)) return refuse(MEMBER_ERRORS.unknownRole);

  const email = typeof input.email === "string" ? input.email.trim().toLowerCase() : "";

  if (!z.email().max(254).safeParse(email).success) return refuse("Enter a valid email address.");

  if (!emailConfigured()) return refuse(NO_EMAIL);

  const context: { client: PoolClient; deliver?: () => void } = { client: db };
  const result = await manage(db, actor, async (owner) => {
    if (!owner && input.role === "owner") return refuse(MEMBER_ERRORS.ownerOnly);

    if (await alreadyMember(db, actor.workspaceId, email))
      return refuse(MEMBER_ERRORS.alreadyMember);

    if (!(await attempt(db, "invite", email, await headers()))) return refuse(THROTTLED);

    // Also retire expired links so a later re-send cannot revive a replaced
    // invitation. The transaction rolls back if replacement isn't allowed.
    const { rows } = await db.query<{ role: Role }>(
      `UPDATE workspace_invitations SET status = 'canceled'
        WHERE workspace_id = $1 AND lower(email) = $2 AND status = 'pending'
        RETURNING role`,
      [actor.workspaceId, email],
    );

    if (!owner && rows.some((row) => row.role === "owner")) return refuse(MEMBER_ERRORS.ownerOnly);

    if (await atCapacity(db, actor.workspaceId)) return refuse(FULL);

    try {
      const invitation = await creatingInvitation.run(context, async () =>
        authServer.api.createInvitation({
          headers: await headers(),
          body: { email, role: input.role, organizationId: actor.workspaceId },
        }),
      );

      if (invitation.inviterId !== actor.userId || !context.deliver) return refuse(NOT_FOUND);

      return { ok: true };
    } catch (err) {
      if (!isAPIError(err)) throw err;

      switch (err.body?.code) {
        case "USER_IS_ALREADY_A_MEMBER_OF_THIS_ORGANIZATION":
          return refuse(MEMBER_ERRORS.alreadyMember);
        case "INVITATION_LIMIT_REACHED":
          return refuse(FULL);
        default:
          return refuse("Could not send the invitation. Reload the page and try again.");
      }
    }
  });

  if (result.ok) context.deliver?.();

  return result;
}

export async function cancelInvitation(db: Db, actor: Viewer, id: string): Promise<Result> {
  return changeInvitation(db, actor, id, false);
}

export async function resendInvitation(db: Db, actor: Viewer, id: string): Promise<Result> {
  return changeInvitation(db, actor, id, true);
}

async function changeInvitation(
  db: Db,
  actor: Viewer,
  id: string,
  resend: boolean,
): Promise<Result> {
  if (typeof id !== "string" || !isUuid(id)) return refuse(NOT_FOUND);

  let deliver: (() => void) | undefined;
  const result = await manage(db, actor, async (owner) => {
    const args = [actor.workspaceId, id];
    const { rows } = await db.query<InvitationRow>(
      `SELECT email, role FROM workspace_invitations
        WHERE workspace_id = $1 AND id = $2 AND status = 'pending' FOR UPDATE`,
      args,
    );
    const row = rows[0];

    if (!row || !isRole(row.role)) return refuse(NOT_FOUND);

    if (!owner && row.role === "owner") return refuse(MEMBER_ERRORS.ownerOnly);

    if (!resend) {
      await db.query(
        "UPDATE workspace_invitations SET status = 'canceled' WHERE workspace_id = $1 AND id = $2",
        args,
      );

      return { ok: true };
    }

    if (!emailConfigured()) return refuse(NO_EMAIL);

    if (await atCapacity(db, actor.workspaceId, id)) return refuse(FULL);

    if (!(await attempt(db, "invite", row.email, await headers()))) return refuse(THROTTLED);

    if (await alreadyMember(db, actor.workspaceId, row.email))
      return refuse(MEMBER_ERRORS.alreadyMember);

    await db.query(
      "UPDATE workspace_invitations SET expires_at = now() + interval '7 days' WHERE workspace_id = $1 AND id = $2",
      args,
    );
    deliver = () => sendInvitation(row.email, id, actor.organizationName, actor.name, row.role);

    return { ok: true };
  });

  if (result.ok) deliver?.();

  return result;
}

type Acceptance =
  | { ok: true; slug: string }
  | { ok: false; reason: "not_found" | "expired" | "wrong_address" | "unverified" | "owner_limit" };

export async function acceptInvitation(db: Db, account: Account, id: string): Promise<Acceptance> {
  const missing = { ok: false, reason: "not_found" } as const;

  if (typeof id !== "string" || !isUuid(id)) return missing;

  return checkedTransaction<Acceptance>(db, async () => {
    // A stale session cannot vouch for the address or its verification.
    const { rows: users } = await db.query<{ email: string; email_verified: boolean }>(
      `SELECT email, email_verified FROM users WHERE id = $1 AND disabled_at IS NULL
          AND NOT must_change_password FOR UPDATE`,
      [account.userId],
    );
    const user = users[0];

    if (!user) return missing;

    // Lock the workspace before the invitation, as on replacement and
    // cancellation. Re-read the pending state once we own both locks.
    const { rows: orgs } = await db.query<{ id: string; slug: string }>(
      `SELECT w.id, w.slug FROM workspaces w JOIN workspace_invitations i ON i.workspace_id = w.id
        WHERE i.id = $1 FOR NO KEY UPDATE OF w`,
      [id],
    );
    const org = orgs[0];

    if (!org) return missing;

    const { rows } = await db.query<{ role: Role; matches: boolean; expired: boolean }>(
      `SELECT role, lower(email) = lower($3) AS matches, expires_at <= clock_timestamp() AS expired
         FROM workspace_invitations WHERE id = $1 AND workspace_id = $2 AND status = 'pending'
         FOR UPDATE`,
      [id, org.id, user.email],
    );
    const row = rows[0];

    if (!row || !isRole(row.role)) return missing;

    if (row.expired) return { ok: false, reason: "expired" };

    if (!row.matches) return { ok: false, reason: "wrong_address" };

    if (!user.email_verified) return { ok: false, reason: "unverified" };

    if (row.role === "owner") {
      const existing = await db.query(
        "SELECT 1 FROM workspace_members WHERE workspace_id=$1 AND user_id=$2",
        [org.id, account.userId],
      );

      if (!existing.rows.length) {
        try {
          await assertMayOwnAnother(db, account.userId);
        } catch (error) {
          if (error instanceof OwnerLimitError) return { ok: false, reason: "owner_limit" };

          throw error;
        }
      }
    }

    await db.query(
      `INSERT INTO workspace_members (workspace_id, user_id, role)
       VALUES ($1, $2, $3) ON CONFLICT (workspace_id, user_id) DO NOTHING`,
      [org.id, account.userId, row.role],
    );
    await db.query(
      "UPDATE workspace_invitations SET status = 'accepted' WHERE id = $1 AND workspace_id = $2",
      [id, org.id],
    );

    return { ok: true, slug: org.slug };
  });
}
