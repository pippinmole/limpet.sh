"use server";

import { revalidatePath } from "next/cache";
import type { PoolClient } from "pg";

import { pool } from "@/lib/db";
import * as accounts from "@/lib/organizations/accounts";
import * as membership from "@/lib/organizations/membership";
import type { Db } from "@/lib/organizations/transaction";
import type { Role } from "@/lib/roles";
import { ForbiddenError, requireAdmin, type Viewer } from "@/lib/viewer";

import { validateNewMember, validatePassword } from "./validation";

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
  change: (db: Db, actor: Viewer) => Promise<MemberActionResult>,
): Promise<MemberActionResult> {
  let actor: Viewer;

  try {
    actor = await requireAdmin();
  } catch (err) {
    if (err instanceof ForbiddenError) return { ok: false, error: err.message };

    throw err;
  }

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

  if (result.ok) revalidatePath("/dashboard/settings/members");

  return result;
}

export type NewMemberInput = {
  username: string;
  email: string;
  name: string;
  role: string;
  password: string;
};

export async function createMember(input: NewMemberInput): Promise<MemberActionResult> {
  return asAdmin(async (db, actor) => {
    const { member, fieldErrors } = validateNewMember(input);

    if (!member) return { ok: false, error: "Check the highlighted fields.", fieldErrors };

    return accounts.createAccount(db, actor, member);
  });
}

// login: a username or email.
export async function addExistingMember(login: string, role: Role): Promise<MemberActionResult> {
  return asAdmin((db, actor) => membership.addExistingAccount(db, actor, login, role));
}

export async function setMemberRole(id: string, role: Role): Promise<MemberActionResult> {
  return asAdmin((db, actor) => membership.changeRole(db, actor, id, role));
}

// Takes them out of the organization. Their account stays.
export async function removeMember(id: string): Promise<MemberActionResult> {
  return asAdmin((db, actor) => membership.removeMember(db, actor, id));
}

export async function resetMemberPassword(
  id: string,
  password: string,
): Promise<MemberActionResult> {
  return asAdmin(async (db, actor) => {
    const invalid = validatePassword(password);

    if (invalid) return { ok: false, error: invalid, fieldErrors: { password: invalid } };

    return accounts.resetPassword(db, actor, id, password);
  });
}

export async function setMemberDisabled(
  id: string,
  disabled: boolean,
): Promise<MemberActionResult> {
  return asAdmin(async (db, actor) => {
    if (typeof disabled !== "boolean") return { ok: false, error: "Invalid request." };

    return accounts.setAccountDisabled(db, actor, id, disabled);
  });
}

export async function deleteMemberAccount(id: string): Promise<MemberActionResult> {
  return asAdmin((db, actor) => accounts.deleteAccount(db, actor, id));
}
