"use server";

import { isAPIError } from "better-auth/api";
import { refresh } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { logOut } from "@/components/layout/actions";
import { authServer } from "@/lib/auth";
import { beginEmailChange } from "@/lib/change-email";
import { pool, withConnection } from "@/lib/db";
import { deleteOwnAccount } from "@/lib/organizations/accounts";
import { leaveOrganization } from "@/lib/organizations/membership";
import { landingPath, requireAccount, viewerForMembership } from "@/lib/viewer";

const wrong = "The current password is wrong.";

async function validPassword(data: FormData) {
  const password = String(data.get("password") ?? "");

  try {
    await authServer.api.verifyPassword({ body: { password }, headers: await headers() });

    return true;
  } catch (error) {
    if (isAPIError(error)) return false;

    throw error;
  }
}

export async function updateProfile(_state: unknown, data: FormData) {
  const account = await requireAccount();
  const name = String(data.get("name") ?? "").trim();

  if (!name || name.length > 100)
    return { ok: false, message: "Enter a name of up to 100 characters." };

  const result = await pool.query(
    "UPDATE users SET name=$2,updated_at=now() WHERE id=$1 AND disabled_at IS NULL AND NOT must_change_password",
    [account.userId, name],
  );

  if (!result.rowCount) return { ok: false, message: "Sign in again to save your name." };

  refresh();

  return { ok: true, message: "Name saved." };
}

export async function changeEmail(_state: unknown, data: FormData) {
  const account = await requireAccount();
  const email = String(data.get("email") ?? "")
    .trim()
    .toLowerCase();

  if (!z.email().safeParse(email).success)
    return { ok: false, message: "Enter a valid email address." };

  if (!(await validPassword(data))) return { ok: false, message: wrong };

  const result = await beginEmailChange(account, email);

  if (!result.ok) return { ok: false, message: result.error };

  refresh();

  return {
    ok: true,
    message: result.pending
      ? "Check your new inbox. Open the link within an hour while signed in to this account."
      : "Email changed.",
  };
}

export async function leave(_state: unknown, data: FormData) {
  const account = await requireAccount();
  const slug = String(data.get("slug") ?? "");
  const viewer = await viewerForMembership(account.userId, { slug });

  if (!viewer) return { ok: false, error: "You are no longer a member of this organization." };

  const result = await withConnection((db) => leaveOrganization(db, viewer));

  if (!result.ok) return result;

  refresh();
  redirect(await landingPath(account.userId));
}

export async function deleteMyAccount(_state: unknown, data: FormData) {
  const account = await requireAccount();

  if (!(await validPassword(data))) return { ok: false, error: wrong, solelyOwned: [] };

  const result = await withConnection((db) => deleteOwnAccount(db, account));

  if (!result.ok) return result;

  return logOut();
}
