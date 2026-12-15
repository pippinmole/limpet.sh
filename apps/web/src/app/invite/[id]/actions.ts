"use server";

import { isAPIError } from "better-auth/api";
import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { authServer, requestVerification } from "@/lib/auth";
import { withConnection } from "@/lib/db";
import { emailConfigured } from "@/lib/email";
import { invitationLink } from "@/lib/organizations/invitation-link";
import { acceptInvitation } from "@/lib/organizations/invitations";
import { orgPath } from "@/lib/organizations/path";
import { isUuid } from "@/lib/queries-inventory";
import { getAccount, requireAccount } from "@/lib/viewer";

function invitationPath(id: string) {
  if (typeof id !== "string" || !isUuid(id)) redirect("/login");

  return "/invite/" + id;
}

export async function joinOrganization(id: string) {
  const account = await requireAccount();
  const result = await withConnection((db) => acceptInvitation(db, account, id));

  // Render the new state if the invitation or account changed in another tab.
  redirect(
    result.ok
      ? orgPath(result.slug)
      : invitationPath(id) + (result.reason === "owner_limit" ? "?ownerLimit=1" : ""),
  );
}

export async function verifyForInvitation(id: string) {
  const next = invitationPath(id);
  const account = await getAccount();

  if (!account) redirect("/login?next=" + encodeURIComponent(next));

  if (
    !account.emailVerified &&
    emailConfigured() &&
    (await invitationLink(id, account.email))?.matches
  ) {
    try {
      await requestVerification(account, next);
    } catch (err) {
      if (isAPIError(err) && err.body?.code === "ATTEMPT_LIMIT") redirect(next + "?sent=limited");

      throw err;
    }

    redirect(next + "?sent=1");
  }

  redirect(next);
}

export async function signOutForInvitation(id: string) {
  const next = invitationPath(id);

  await authServer.api.signOut({ headers: await headers() });
  redirect(next);
}
