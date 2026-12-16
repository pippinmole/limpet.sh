import { notFound, redirect } from "next/navigation";
import { cache } from "react";

import { API_TOKEN_PREFIX, auth, authServer } from "./auth";
import { isHosted } from "./settings";
import { pool } from "./db";
import { mayCreateOrganization } from "./organizations/manage";
import { orgPath } from "./organizations/path";
import { slugError } from "./organizations/slug";
import { isUuid } from "./queries-inventory";
import { ADMIN_ONLY_MESSAGE, canAdminister, isRole, type Role } from "./roles";

// Who is looking, and at which organization (docs/MEMBERS.md).
//
// An organization is a workspaces row. A person's role is the one on their
// membership of it (workspace_members): members read its hosts, agents,
// channels, rules and reports, and every query is scoped by
// viewer.workspaceId. Writes additionally need an owner or admin: every
// mutating server action calls requireAdmin before touching the database.
// Hiding controls in the UI is only the UX layer.
//
// The organization is the part of a page's address after /dashboard
// (/dashboard/acme/hosts), and nothing outside the page checks it: every
// page, layout that loads data and route handler under app/dashboard/[org]
// calls requireViewer (or getViewer) with it, and every server action there
// takes it as its first argument.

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
    email_verified: boolean;
    email: string;
    name: string;
    username: string | null;
  }>(
    `SELECT w.id AS workspace_id, w.slug, w.name AS organization_name, m.role,
            u.must_change_password, u.disabled_at IS NOT NULL AS disabled,
            u.email, u.name, u.username, u.email_verified
       FROM workspace_members m
       JOIN workspaces w ON w.id = m.workspace_id
       JOIN users u ON u.id = m.user_id
      WHERE m.user_id = $1 AND w.suspended_at IS NULL ${which}`,
    [userId, ...params],
  );
  const v = rows[0];

  if (!v || v.disabled || (isHosted() && !v.email_verified) || !isRole(v.role)) return null;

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

// The signed-in person, whatever organizations they are in.
export type Account = {
  userId: string;
  email: string;
  name: string;
  username: string | null;
  mustChangePassword: boolean;
  emailVerified: boolean;
};

// The signed-in, enabled account, or null. React-cached: one query per request.
export const getAccount = cache(async (): Promise<Account | null> => {
  const session = await auth();
  const id = session?.user?.id;

  if (!id) return null;

  const { rows } = await pool.query<Account>(
    `SELECT id AS "userId", email, name, username,
            must_change_password AS "mustChangePassword",
            email_verified AS "emailVerified"
       FROM users
      WHERE id = $1 AND disabled_at IS NULL`,
    [id],
  );

  return rows[0] ?? null;
});

// The signed-in account as a Viewer of the organization in the address, or
// null: signed out, not a member, or no such organization. Callers must not
// tell the last two apart. React-cached per slug: layout, page and
// generateMetadata share one query.
export const getViewer = cache(async (slug: string): Promise<Viewer | null> => {
  if (slugError(slug)) return null;

  const account = await getAccount();

  return account ? viewerForMembership(account.userId, { slug }) : null;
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
export type McpAccessTokenClaims = {
  sub?: string;
  azp?: unknown;
  limpet_org?: unknown;
  scope?: unknown;
};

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

  const workspaceId = claims.limpet_org;

  if (typeof workspaceId !== "string" || !isUuid(workspaceId)) return null;

  const [viewer, client] = await Promise.all([
    viewerForMembership(userId, { workspaceId }),
    pool.query<{ id: string; name: string | null }>(
      `SELECT c.id, c.name
         FROM oauth_clients c
        WHERE c.client_id = $1 AND NOT coalesce(c.disabled, false)
          AND EXISTS (SELECT 1 FROM oauth_consents oc
                       WHERE oc.client_id = c.client_id AND oc.user_id = $2 AND oc.reference_id = $3)`,
      [clientId, userId, workspaceId],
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

  const viewer = await findViewer(
    key.referenceId,
    `AND EXISTS (SELECT 1 FROM api_tokens t WHERE t.id = $2
                 AND t.user_id = m.user_id AND t.workspace_id = m.workspace_id)`,
    [key.id],
  );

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

// Pages outside an organization: the account, or a redirect to sign in (or
// to pick a new password first, after an admin set a temporary one).
export function needsVerification(account: Pick<Account, "emailVerified">): boolean {
  return isHosted() && !account.emailVerified;
}

export async function requireAccount(): Promise<Account> {
  const account = await getAccount();

  if (!account) redirect("/login");

  if (needsVerification(account)) redirect("/verify-email");

  if (account.mustChangePassword) redirect("/change-password");

  return account;
}

// Pages and layouts inside an organization: the viewer, or requireAccount's
// redirects. An organization the person isn't in and one that doesn't exist
// are the same "not found". An address that can't be an organization's is
// "not found" for everyone, before asking anyone to sign in.
export async function requireViewer(slug: string): Promise<Viewer> {
  if (slugError(slug)) notFound();

  const account = await requireAccount();
  const viewer = await getViewer(slug);

  if (!viewer) {
    if (await inSuspendedOrganization(account.userId, slug)) {
      redirect("/account?suspended=" + slug);
    }

    notFound();
  }

  return viewer;
}

// Whether the person belongs to the suspended organization at this slug.
// React-cached like getViewer, so a layout and page that both turn someone
// away share one query and answer in step.
const inSuspendedOrganization = cache(async (userId: string, slug: string) => {
  const { rows } = await pool.query(
    `SELECT 1 FROM workspaces w JOIN workspace_members m ON m.workspace_id=w.id
     WHERE w.slug=$1 AND m.user_id=$2 AND w.suspended_at IS NOT NULL`,
    [slug, userId],
  );

  return rows.length > 0;
});

// Where a signed-in person starts: the organization they used last if they
// are still in it, else their oldest membership. With none, offer creation
// only where permitted.
export async function landingPath(userId: string): Promise<string> {
  if (isHosted()) {
    const { rows } = await pool.query<{ email_verified: boolean }>(
      "SELECT email_verified FROM users WHERE id = $1 AND disabled_at IS NULL",
      [userId],
    );

    if (!rows[0]?.email_verified) return "/verify-email";
  }

  const { rows } = await pool.query<{ slug: string }>(
    `SELECT w.slug
       FROM workspace_members m
       JOIN workspaces w ON w.id = m.workspace_id
       JOIN users u ON u.id = m.user_id
      WHERE m.user_id = $1
      ORDER BY (m.workspace_id IS NOT DISTINCT FROM u.last_workspace_id) DESC,
               m.created_at, m.id
      LIMIT 1`,
    [userId],
  );

  if (rows[0]) return orgPath(rows[0].slug);

  return (await mayCreateOrganization({ userId })) ? NEW_ORGANIZATION_PATH : NO_ORGANIZATION_PATH;
}

// The person as a Viewer of the organization landingPath would pick, among
// those they can use, for pages outside an organization that still show its
// dashboard (/account). Null when there is none. It only reads: looking at
// such a page doesn't change which organization was used last.
export function lastUsedViewer(userId: string): Promise<Viewer | null> {
  return findViewer(
    userId,
    `ORDER BY (m.workspace_id IS NOT DISTINCT FROM u.last_workspace_id) DESC,
              m.created_at, m.id
      LIMIT 1`,
  );
}

export const NEW_ORGANIZATION_PATH = "/new";
export const NO_ORGANIZATION_PATH = "/no-organization";

// Records the organization for landingPath. Writes only when it changed:
// the layout calls this on every page load.
export async function rememberOrganization(
  viewer: Pick<Viewer, "userId" | "workspaceId">,
): Promise<void> {
  await pool.query(
    `UPDATE users SET last_workspace_id = $2
      WHERE id = $1 AND last_workspace_id IS DISTINCT FROM $2`,
    [viewer.userId, viewer.workspaceId],
  );
}

// Thrown by requireActionViewer, requireAdmin and requireOwner. Next hides a
// thrown message from the browser in production, so server actions that
// return a result turn it into one with orRefusal.
export class ForbiddenError extends Error {
  constructor(message = ADMIN_ONLY_MESSAGE) {
    super(message);
    this.name = "ForbiddenError";
  }
}

// Server actions: the signed-in person as a Viewer of the organization they
// name, unless they are still on a temporary password. The slug comes from
// the network, so it can be anything, whatever its type says. One that can't
// be an organization's, one that doesn't exist and one the person isn't in
// are refused alike.
export async function requireActionViewer(slug: string): Promise<Viewer> {
  const account = await getAccount();

  if (!account) throw new ForbiddenError("You are not signed in.");

  if (needsVerification(account)) throw new ForbiddenError("Verify your email address first.");

  if (account.mustChangePassword) throw new ForbiddenError("Choose a new password first.");

  const viewer =
    typeof slug === "string" && !slugError(slug)
      ? await viewerForMembership(account.userId, { slug })
      : null;

  if (!viewer) {
    throw new ForbiddenError("This organization doesn't exist, or you are not in it.");
  }

  return viewer;
}

// Every server action that writes: an owner or admin of the organization.
export async function requireAdmin(slug: string): Promise<Viewer> {
  const viewer = await requireActionViewer(slug);

  if (!viewer.isAdmin) throw new ForbiddenError();

  return viewer;
}

// Writes only an owner makes: the organization's name, address and deletion.
export async function requireOwner(slug: string): Promise<Viewer> {
  const viewer = await requireActionViewer(slug);

  if (!viewer.isOwner) throw new ForbiddenError("Only owners can do this.");

  return viewer;
}

// The viewer one of the above lets through, or its refusal as the result
// for the server action to return:
//   const viewer = await orRefusal(requireAdmin(org));
//   if ("ok" in viewer) return viewer;
export async function orRefusal(
  gate: Promise<Viewer>,
): Promise<Viewer | { ok: false; error: string }> {
  try {
    return await gate;
  } catch (err) {
    if (err instanceof ForbiddenError) return { ok: false, error: err.message };

    throw err;
  }
}
