"use server";

import { withConnection } from "@/lib/db";
import {
  createOrganization,
  type OrganizationInput,
  type SaveResult,
} from "@/lib/organizations/manage";
import { refreshOrganization } from "@/lib/organizations/refresh";
import { getAccount, needsVerification } from "@/lib/viewer";

export async function createNewOrganization(input: OrganizationInput): Promise<SaveResult> {
  const account = await getAccount();

  if (!account) return { ok: false, error: "You are not signed in." };

  if (needsVerification(account)) return { ok: false, error: "Verify your email address first." };

  const result = await withConnection((db) => createOrganization(db, account, input));

  if (result.ok) refreshOrganization();

  return result;
}
