"use server";

import type { PoolClient } from "pg";

import { type Db, pool, withConnection } from "@/lib/db";
import * as accounts from "@/lib/organizations/accounts";
import { validateNewMember, validatePassword } from "@/lib/organizations/member-input";
import * as invitations from "@/lib/organizations/invitations";
import * as membership from "@/lib/organizations/membership";
import { refreshOrganization } from "@/lib/organizations/refresh";
import type { Role } from "@/lib/roles";
import { orRefusal, requireAdmin, type Viewer } from "@/lib/viewer";

// Settings > Members (docs/MEMBERS.md). Each action checks who is signed in
// and what the form sent, then hands over to lib/organizations, which
// decides whether this person may do it, in the transaction that does it.

export type MemberActionResult =
  | { ok: true }
  | { ok: false; error: string; fieldErrors?: Record<string, string> };

// Runs change as the signed-in administrator, on one connection: its
// transaction needs all its queries on the same one. Checked out at the
// first query, because hashing and Better Auth's sign-up come before that,
// and sign-up takes connections from the same small pool.
async function asAdmin(
  org: string,
  change: (db: Db, actor: Viewer) => Promise<MemberActionResult>,
): Promise<MemberActionResult> {
  const actor = await orRefusal(requireAdmin(org));

  if ("ok" in actor) return actor;

  let client: PoolClient | undefined;
  const db: Db = {
    query: async (text, values) => {
      client ??= await pool.connect();

      return client.query(text, values);
    },
  };
  let result: MemberActionResult;

  try {
    result = await change(db, actor);
  } catch (err) {
    // Closed rather than reused: its transaction may still be open.
    client?.release(true);
    throw err;
  }

  client?.release();

  if (result.ok) refreshOrganization();

  return result;
}

export type NewMemberInput = {
  username: string;
  email: string;
  name: string;
  role: string;
  password: string;
};

export async function createMember(
  org: string,
  input: NewMemberInput,
): Promise<MemberActionResult> {
  return asAdmin(org, async (db, actor) => {
    const { member, fieldErrors } = validateNewMember(input);

    if (!member) return { ok: false, error: "Check the highlighted fields.", fieldErrors };

    return accounts.createAccount(db, actor, member);
  });
}

// login: a username or email.
export async function addExistingMember(
  org: string,
  login: string,
  role: Role,
): Promise<MemberActionResult> {
  return asAdmin(org, (db, actor) => membership.addExistingAccount(db, actor, login, role));
}

export async function setMemberRole(
  org: string,
  id: string,
  role: Role,
): Promise<MemberActionResult> {
  return asAdmin(org, (db, actor) => membership.changeRole(db, actor, id, role));
}

// Takes them out of the organization. Their account stays.
export async function removeMember(org: string, id: string): Promise<MemberActionResult> {
  return asAdmin(org, (db, actor) => membership.removeMember(db, actor, id));
}

export async function resetMemberPassword(
  org: string,
  id: string,
  password: string,
): Promise<MemberActionResult> {
  return asAdmin(org, async (db, actor) => {
    const invalid = validatePassword(password);

    if (invalid) return { ok: false, error: invalid, fieldErrors: { password: invalid } };

    return accounts.resetPassword(db, actor, id, password);
  });
}

export async function setMemberDisabled(
  org: string,
  id: string,
  disabled: boolean,
): Promise<MemberActionResult> {
  return asAdmin(org, async (db, actor) => {
    if (typeof disabled !== "boolean") return { ok: false, error: "Invalid request." };

    return accounts.setAccountDisabled(db, actor, id, disabled);
  });
}

export async function deleteMemberAccount(org: string, id: string): Promise<MemberActionResult> {
  return asAdmin(org, (db, actor) => accounts.deleteAccount(db, actor, id));
}

export async function inviteMember(
  org: string,
  input: { email: string; role: Role },
): Promise<MemberActionResult> {
  const actor = await orRefusal(requireAdmin(org));

  if ("ok" in actor) return actor;

  const result = await withConnection((db) => invitations.inviteMember(db, actor, input));

  if (result.ok) refreshOrganization();

  return result;
}

export async function cancelInvitation(org: string, id: string): Promise<MemberActionResult> {
  return asAdmin(org, (db, actor) => invitations.cancelInvitation(db, actor, id));
}

export async function resendInvitation(org: string, id: string): Promise<MemberActionResult> {
  return asAdmin(org, (db, actor) => invitations.resendInvitation(db, actor, id));
}
