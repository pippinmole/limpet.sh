import { redirect } from "next/navigation";
import { cache } from "react";

import { API_TOKEN_PREFIX, auth, authServer } from "./auth";
import { pool } from "./db";
import { isUuid } from "./queries-inventory";
import { ADMIN_ONLY_MESSAGE, canAdminister, isRole, type Role } from "./roles";

// Who is looking, and at which organization (docs/MEMBERS.md).
//
// An organization is a workspaces row. A person's role is the one on their
// membership of it (workspace_members): members read its hosts, agents,
// channels, rules and reports, and every query is scoped by
// viewer.workspaceId. Writes additionally need an owner or admin: every
// mutating server action and route handler calls requireAdmin() before
// touching the database. Hiding controls in the UI is only the UX layer.

export type Viewer = {
  userId: string;
  workspaceId: string;
  slug: string;
  organizationName: string;
  role: Role;
  isAdmin: boolean; // owners and admins
  isOwner: boolean;
  email: string;
  name: string;
  username: string | null;
  mustChangePassword: boolean;
};

// Role and flags come from the membership and users rows on every call
// (never from a session or a token), so a role change, a removal or a
// disable applies on the next request. Shared by the dashboard (session
// cookie, getViewer) and /api/mcp (bearer credential, getMcpViewer) so the
// two can't drift.
async function findViewer(
  userId: string,
  which: string,
  params: string[] = [],
): Promise<Viewer | null> {
  const { rows } = await pool.query<{
    workspace_id: string;
    slug: string;
    organization_name: string;
    role: string;
    must_change_password: boolean;
    disabled: boolean;
    email: string;
    name: string;
    username: string | null;
  }>(
    `SELECT w.id AS workspace_id, w.slug, w.name AS organization_name, m.role,
            u.must_change_password, u.disabled_at IS NOT NULL AS disabled,
            u.email, u.name, u.username
       FROM workspace_members m
       JOIN workspaces w ON w.id = m.workspace_id
       JOIN users u ON u.id = m.user_id
      WHERE m.user_id = $1 ${which}`,
    [userId, ...params],
  );
  const v = rows[0];

  if (!v || v.disabled || !isRole(v.role)) return null;

  return {
    userId,
    workspaceId: v.workspace_id,
    slug: v.slug,
    organizationName: v.organization_name,
    role: v.role,
    isAdmin: canAdminister(v.role),
    isOwner: v.role === "owner",
    email: v.email,
    name: v.name,
    username: v.username,
    mustChangePassword: v.must_change_password,
  };
}

// The user as a Viewer of this organization, or null when they have no
// membership in it or their account is disabled.
export function viewerForMembership(
  userId: string,
  by: { slug: string } | { workspaceId: string },
): Promise<Viewer | null> {
  return "slug" in by
    ? findViewer(userId, "AND w.slug = $2", [by.slug])
    : findViewer(userId, "AND w.id = $2", [by.workspaceId]);
}

// The user as a Viewer of their oldest membership. Temporary: for callers
// that don't say which organization they mean yet.
export function viewerForOnlyMembership(userId: string): Promise<Viewer | null> {
  return findViewer(userId, "ORDER BY m.created_at, m.id LIMIT 1");
}

// The signed-in, enabled user, or null. React-cached: one query per request.
export const getViewer = cache(async (): Promise<Viewer | null> => {
  const session = await auth();
  const id = session?.user?.id;

  if (!id) return null;

  return viewerForOnlyMembership(id);
});

// The credential an /api/mcp call was made with (docs/MCP.md#the-mcp-viewer).
// An OAuth grant, or an API token (upk_…) for a headless client.
export type McpCredential =
  | {
      kind: "oauth";
      clientId: string; // the OAuth client_id (a CIMD client's metadata URL)
      oauthClientId: string; // oauth_clients.id, which mcp_calls references
      clientName: string | null;
      scopes: string[];
    }
  | {
      kind: "api_token";
      clientId: string; // the token's id, so each token is its own client
      apiTokenId: string; // api_tokens.id, which mcp_calls references
      clientName: string | null; // the token's name
      scopes: string[];
    };

export type McpViewer = Viewer & { credential: McpCredential };

// The verified claims of an OAuth access token as requireMcpAuth hands them
// over (signature, issuer, audience and expiry already checked).
export type McpAccessTokenClaims = { sub?: string; azp?: unknown; scope?: unknown };

// /api/mcp: the Viewer behind a verified bearer credential, or null (the
// route answers 401, so the client signs in again) when the user has no
// membership or is disabled, the client is gone or disabled, or the user no longer
// consents to the client. The consent check makes revoking a connected app
// take effect on the next call rather than when the access token expires.
// A user on a temporary password still resolves (mustChangePassword): the
// tools refuse with a message telling them to choose a password first.
export async function getMcpViewer(claims: McpAccessTokenClaims): Promise<McpViewer | null> {
  const userId = claims.sub;
  const clientId = typeof claims.azp === "string" ? claims.azp : null;

  if (!userId || !isUuid(userId) || !clientId) return null;

  const [viewer, client] = await Promise.all([
    viewerForOnlyMembership(userId),
    pool.query<{ id: string; name: string | null }>(
      `SELECT c.id, c.name
         FROM oauth_clients c
        WHERE c.client_id = $1 AND NOT coalesce(c.disabled, false)
          AND EXISTS (SELECT 1 FROM oauth_consents oc
                       WHERE oc.client_id = c.client_id AND oc.user_id = $2)`,
      [clientId, userId],
    ),
  ]);
  const c = client.rows[0];

  if (!viewer || !c) return null;

  const scopes = typeof claims.scope === "string" ? claims.scope.split(" ").filter(Boolean) : [];

  return {
    ...viewer,
    credential: { kind: "oauth", clientId, oauthClientId: c.id, clientName: c.name, scopes },
  };
}

// The upk_ API token an /api/mcp request carries as its bearer credential,
// or null: any other bearer credential is an OAuth access token, and goes
// to requireMcpAuth and getMcpViewer.
export function bearerApiToken(request: Request): string | null {
  const m = /^Bearer\s+(\S+)\s*$/i.exec(request.headers.get("authorization") ?? "");

  return m?.[1].startsWith(API_TOKEN_PREFIX) ? m[1] : null;
}

// /api/mcp with an API token: the Viewer it belongs to, or null (401) when
// the token is unknown, revoked, disabled or expired (the plugin checks the
// hash, enabled and expires_at, and records the use as last_request), or
// its user has no membership or is disabled. The rest is getMcpViewer's:
// role and flags from the database on every call; a temporary password still resolves.
// Tokens carry mcp:read only.
export async function getMcpApiTokenViewer(token: string): Promise<McpViewer | null> {
  const res = await authServer.api.verifyApiKey({ body: { key: token } });
  const key = res.valid ? res.key : null;

  if (!key || !isUuid(key.referenceId)) return null;

  const viewer = await viewerForOnlyMembership(key.referenceId);

  if (!viewer) return null;

  return {
    ...viewer,
    credential: {
      kind: "api_token",
      clientId: key.id,
      apiTokenId: key.id,
      clientName: key.name ?? null,
      scopes: ["mcp:read"],
    },
  };
}

// Pages and layouts: the viewer, or a redirect to sign in (or to pick a new
// password first, after an admin set a temporary one).
export async function requireViewer(): Promise<Viewer> {
  const viewer = await getViewer();

  if (!viewer) redirect("/login");

  if (viewer.mustChangePassword) redirect("/change-password");

  return viewer;
}

// Thrown by requireAdmin / requireActionViewer. Server actions let it
// propagate (the UI never offers these actions to members) or turn it into
// their own { ok: false } result.
export class ForbiddenError extends Error {
  constructor(message = ADMIN_ONLY_MESSAGE) {
    super(message);
    this.name = "ForbiddenError";
  }
}

// Server actions and route handlers that only read: any signed-in viewer
// who isn't still on a temporary password.
export async function requireActionViewer(): Promise<Viewer> {
  const viewer = await getViewer();

  if (!viewer) throw new ForbiddenError("You are not signed in.");

  if (viewer.mustChangePassword) throw new ForbiddenError("Choose a new password first.");

  return viewer;
}

// Every server action or route handler that writes: an owner or admin, or throws.
export async function requireAdmin(): Promise<Viewer> {
  const viewer = await requireActionViewer();

  if (!viewer.isAdmin) throw new ForbiddenError();

  return viewer;
}
