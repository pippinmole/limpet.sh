"use server";

import { withConnection } from "@/lib/db";
import {
  deleteOrganization,
  updateOrganization,
  type OrganizationInput,
  type SaveResult,
} from "@/lib/organizations/manage";
import { leaveOrganization } from "@/lib/organizations/membership";
import { refreshOrganization } from "@/lib/organizations/refresh";
import { refuse, type Result } from "@/lib/organizations/transaction";
import { orRefusal, requireActionViewer, requireOwner } from "@/lib/viewer";

// A freed address can be claimed by another organization the user belongs
// to. Bind the form to the ID it displayed as well as checking the address.
const changed = "This organization no longer has this address. Reload the page.";

export async function saveOrganization(
  org: string,
  workspaceId: string,
  input: OrganizationInput,
): Promise<SaveResult> {
  const actor = await orRefusal(requireOwner(org));

  if ("ok" in actor) return actor;

  if (actor.workspaceId !== workspaceId) return refuse(changed);

  const result = await withConnection((db) => updateOrganization(db, actor, input));

  if (result.ok) refreshOrganization();

  return result;
}

export async function removeOrganization(
  org: string,
  workspaceId: string,
  typedName: string,
): Promise<Result> {
  const actor = await orRefusal(requireOwner(org));

  if ("ok" in actor) return actor;

  if (actor.workspaceId !== workspaceId) return refuse(changed);

  const result = await withConnection((db) => deleteOrganization(db, actor, typedName));

  if (result.ok) refreshOrganization();

  return result;
}

export async function leaveCurrentOrganization(org: string, workspaceId: string): Promise<Result> {
  const actor = await orRefusal(requireActionViewer(org));

  if ("ok" in actor) return actor;

  if (actor.workspaceId !== workspaceId) return refuse(changed);

  const result = await withConnection((db) => leaveOrganization(db, actor));

  if (result.ok) refreshOrganization();

  return result;
}
