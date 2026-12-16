"use server";

import { pool } from "@/lib/db";
import { refreshOrganization } from "@/lib/organizations/refresh";
import { isUuid } from "@/lib/queries-inventory";
import { getRemoteTarget, type RemoteTarget } from "@/lib/queries-remote";
import { orRefusal, requireAdmin } from "@/lib/viewer";

// Agent and host management (DOMAIN_MODEL.md §4.3 "Management"). Every
// mutation is one call to a mgmt_* SQL function (server/migrations/0011), which
// scopes every row it touches by the viewer's workspace id (only admins get here); the Go
// integration tests call the same functions, cross-tenant cases included.
// Arguments are bound parameters; the function name is from the fixed
// union below, never from input.

export type ActionResult = { ok: true } | { ok: false; error: string };

type MgmtFn =
  | "mgmt_revoke_agent"
  | "mgmt_request_rotation"
  | "mgmt_rename_host"
  | "mgmt_set_host_archived"
  | "mgmt_delete_host"
  | "mgmt_dismiss_duplicate"
  | "mgmt_merge_host"
  | "mgmt_detach_host"
  | "mgmt_confirm_host_key"
  | "mgmt_remove_remote_target";

const MESSAGES: Record<string, string> = {
  not_found: "Not found. It may have been deleted or changed; reload the page.",
  revoked: "This limpet is revoked.",
  host_limit: "Server limit reached. Archive or delete a server to make room for this one.",
  merged: "A merged host stays archived.",
  confirmation_mismatch: "The name you typed doesn't match the hostname.",
  not_flagged: "This host is no longer flagged as a duplicate of that host.",
  archived: "Unarchive both hosts before merging.",
  agent_active: "The limpet is still active. Revoke it first, or wait until it stops reporting.",
  host_key_changed:
    "The host presented a different key in the meantime. Check the new fingerprint.",
  invalid_address: "Enter a hostname or an IP address, without a user or port.",
  invalid_port: "The port must be between 1 and 65535.",
  invalid_username: "Use a Linux username: lowercase letters, digits, _ . and -.",
  duplicate_target: "This limpet already collects that address and port.",
};

const fail = (error: string) => ({ ok: false, error }) as const;

// Every action here writes, so every one needs an admin (docs/MEMBERS.md).
// A refusal comes back as a result the dialogs show, like any other error.
async function call(org: string, fn: MgmtFn, args: unknown[]): Promise<ActionResult> {
  const viewer = await orRefusal(requireAdmin(org));

  if ("ok" in viewer) return viewer;

  const params = args.map((_, i) => `$${i + 2}`).join(", ");

  try {
    const { rows } = await pool.query<{ status: string }>(`SELECT ${fn}($1, ${params}) AS status`, [
      viewer.workspaceId,
      ...args,
    ]);
    const status = rows[0]?.status;

    if (status !== "ok") return fail(MESSAGES[status ?? ""] ?? "Something went wrong.");
  } catch (err) {
    console.error(`${fn}:`, err);

    return fail("Something went wrong. Please try again.");
  }

  refreshOrganization();

  return { ok: true };
}

const bad = fail("Invalid request.");
const ids = (...v: unknown[]) => v.every((x) => typeof x === "string" && isUuid(x));

export async function revokeAgent(org: string, agentId: string): Promise<ActionResult> {
  if (!ids(agentId)) return bad;

  return call(org, "mgmt_revoke_agent", [agentId]);
}

export async function requestAgentRotation(org: string, agentId: string): Promise<ActionResult> {
  if (!ids(agentId)) return bad;

  return call(org, "mgmt_request_rotation", [agentId]);
}

export async function renameHost(
  org: string,
  hostId: string,
  label: string,
): Promise<ActionResult> {
  if (!ids(hostId) || typeof label !== "string" || label.length > 100) return bad;

  return call(org, "mgmt_rename_host", [hostId, label]);
}

export async function setHostArchived(
  org: string,
  hostId: string,
  archived: boolean,
): Promise<ActionResult> {
  if (!ids(hostId) || typeof archived !== "boolean") return bad;

  return call(org, "mgmt_set_host_archived", [hostId, archived]);
}

export async function deleteHost(
  org: string,
  hostId: string,
  confirmHostname: string,
): Promise<ActionResult> {
  if (!ids(hostId) || typeof confirmHostname !== "string") return bad;

  return call(org, "mgmt_delete_host", [hostId, confirmHostname]);
}

export async function dismissDuplicate(org: string, hostId: string): Promise<ActionResult> {
  if (!ids(hostId)) return bad;

  return call(org, "mgmt_dismiss_duplicate", [hostId]);
}

export async function mergeHost(
  org: string,
  duplicateId: string,
  originalId: string,
): Promise<ActionResult> {
  if (!ids(duplicateId, originalId)) return bad;

  return call(org, "mgmt_merge_host", [duplicateId, originalId]);
}

export async function detachHost(
  org: string,
  agentId: string,
  hostId: string,
): Promise<ActionResult> {
  if (!ids(agentId, hostId)) return bad;

  return call(org, "mgmt_detach_host", [agentId, hostId]);
}

// Remote (ssh) hosts, migration 0012.

export type AddRemoteHostResult = { ok: true; hostId: string } | { ok: false; error: string };

export async function addRemoteHost(
  org: string,
  input: {
    agentId: string;
    address: string;
    port: number;
    username: string;
    label: string;
  },
): Promise<AddRemoteHostResult> {
  const { agentId, address, port, username, label } = input ?? {};

  if (
    !ids(agentId) ||
    typeof address !== "string" ||
    address.length > 253 ||
    !Number.isInteger(port) ||
    typeof username !== "string" ||
    username.length > 32 ||
    typeof label !== "string" ||
    label.length > 100
  ) {
    return bad;
  }

  const viewer = await orRefusal(requireAdmin(org));

  if ("ok" in viewer) return viewer;

  let status: string | undefined;

  try {
    const { rows } = await pool.query<{ status: string }>(
      `SELECT mgmt_add_remote_host($1, $2, $3, $4, $5, $6) AS status`,
      [viewer.workspaceId, agentId, address, port, username, label],
    );

    status = rows[0]?.status;
  } catch (err) {
    console.error("mgmt_add_remote_host:", err);

    return fail("Something went wrong. Please try again.");
  }

  const hostId = status?.startsWith("ok:") ? status.slice(3) : null;

  if (!hostId) return fail(MESSAGES[status ?? ""] ?? "Something went wrong.");

  refreshOrganization();

  return { ok: true, hostId };
}

// key is the pending key the user was shown; the function refuses if the
// host has presented a different one since.
export async function confirmHostKey(
  org: string,
  agentId: string,
  hostId: string,
  key: string,
): Promise<ActionResult> {
  if (!ids(agentId, hostId) || typeof key !== "string" || key.length > 4096) return bad;

  return call(org, "mgmt_confirm_host_key", [agentId, hostId, key]);
}

export async function removeRemoteTarget(
  org: string,
  agentId: string,
  hostId: string,
): Promise<ActionResult> {
  if (!ids(agentId, hostId)) return bad;

  return call(org, "mgmt_remove_remote_target", [agentId, hostId]);
}

// Polled by the setup dialog while it's open.
export async function fetchRemoteTarget(
  org: string,
  agentId: string,
  hostId: string,
): Promise<RemoteTarget | null> {
  if (!ids(agentId, hostId)) return null;

  const viewer = await orRefusal(requireAdmin(org));

  if ("ok" in viewer) return null;

  return getRemoteTarget(viewer.workspaceId, agentId, hostId);
}
