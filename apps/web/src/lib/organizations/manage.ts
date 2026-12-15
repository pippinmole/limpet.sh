import { pool, type Db } from "@/lib/db";
import {
  isHosted,
  multipleOrganizations,
  newOrganizationHostLimit,
  ownerLimit,
} from "@/lib/settings";
import type { Account, Viewer } from "@/lib/viewer";

import { slugError } from "./slug";
import { inTransaction, lockMemberships, lockUsers, refuse, type Result } from "./transaction";

export type OrganizationInput = { name: string; slug: string };
export type SaveResult = { ok: true; slug: string } | { ok: false; error: string };

const ownerOnly = "Only owners can do this.";
const cannotCreate = "You can't create an organization on this install.";

async function ownedCount(db: Db, userId: string): Promise<number> {
  const { rows } = await db.query<{ owned: number }>(
    `SELECT count(*)::int AS owned FROM workspace_members m
      WHERE m.user_id = $1 AND m.role = 'owner'`,
    [userId],
  );
  return rows[0].owned;
}

async function eligibleOwner(db: Db, userId: string): Promise<boolean> {
  const { rowCount } = await db.query(
    `SELECT 1 FROM users WHERE id=$1 AND disabled_at IS NULL AND NOT must_change_password
      AND (NOT $2::boolean OR email_verified)`,
    [userId, isHosted()],
  );
  return Boolean(rowCount);
}

export async function mayCreateOrganization(account: Pick<Account, "userId">): Promise<boolean> {
  const limit = ownerLimit();
  if (limit === null && !multipleOrganizations()) return false;
  if (!(await eligibleOwner(pool, account.userId))) return false;
  const owned = await ownedCount(pool, account.userId);
  return limit === null ? owned > 0 : owned < limit;
}

// Membership changes also lock the user first. Count after acquiring the
// lock, on the same connection and in the transaction that inserts the row.
export async function lockOwner(db: Db, userId: string): Promise<{ owned: number }> {
  await lockUsers(db, [userId]);
  return { owned: await ownedCount(db, userId) };
}

export class OwnerLimitError extends Error {
  constructor(limit: number) {
    super(`You can own up to ${limit} organizations.`);
    this.name = "OwnerLimitError";
  }
}

export async function assertMayOwnAnother(db: Db, userId: string): Promise<void> {
  const limit = ownerLimit();
  if (limit === null) return;
  if ((await lockOwner(db, userId)).owned >= limit) throw new OwnerLimitError(limit);
}

async function checkOwner(db: Db, viewer: Viewer) {
  const { userId, workspaceId, slug } = viewer;
  await lockUsers(db, [userId]);
  await lockMemberships(db, [workspaceId], [userId]);
  const { rows } = await db.query<{ name: string }>(
    `SELECT w.name FROM workspaces w
       JOIN workspace_members m ON m.workspace_id = w.id
       JOIN users u ON u.id = m.user_id
      WHERE w.id = $1 AND w.slug = $2 AND m.user_id = $3 AND m.role = 'owner'
        AND u.disabled_at IS NULL AND NOT u.must_change_password
        AND (NOT $4::boolean OR u.email_verified)`,
    [workspaceId, slug, userId, isHosted()],
  );
  return rows[0];
}

async function save(
  db: Db,
  input: OrganizationInput,
  change: (input: OrganizationInput) => Promise<Result>,
): Promise<SaveResult> {
  const name = typeof input?.name === "string" ? input.name.trim() : "";
  if (!name || name.includes("\0")) return refuse("Enter an organization name.");
  const slug = typeof input.slug === "string" ? input.slug : "";
  const invalid = slugError(slug);
  if (invalid) return refuse(invalid);
  try {
    const result = await inTransaction(db, () => change({ name, slug }));
    return result.ok ? { ok: true, slug } : result;
  } catch (error) {
    if (error instanceof OwnerLimitError) return refuse(error.message);
    // The unique index decides even if two accounts claim the same address.
    if (
      error instanceof Error &&
      "constraint" in error &&
      error.constraint === "workspaces_slug_key"
    ) {
      return refuse("That address is taken.");
    }
    throw error;
  }
}

export async function createOrganization(
  db: Db,
  account: Account,
  input: OrganizationInput,
): Promise<SaveResult> {
  if ((!isHosted() && !multipleOrganizations()) || account.mustChangePassword)
    return refuse(cannotCreate);
  return save(db, input, async ({ name, slug }) => {
    await lockUsers(db, [account.userId]);
    if (!(await eligibleOwner(db, account.userId))) return refuse(cannotCreate);
    if (!isHosted() && !(await ownedCount(db, account.userId))) return refuse(cannotCreate);
    await assertMayOwnAnother(db, account.userId);
    await db.query(
      `WITH created AS (
         INSERT INTO workspaces (name, slug, host_limit) VALUES ($1, $2, $4) RETURNING id
       ) INSERT INTO workspace_members (workspace_id, user_id, role)
         SELECT id, $3, 'owner' FROM created`,
      [name, slug, account.userId, newOrganizationHostLimit()],
    );
    return { ok: true };
  });
}

export async function updateOrganization(
  db: Db,
  viewer: Viewer,
  input: OrganizationInput,
): Promise<SaveResult> {
  return save(db, input, async ({ name, slug }) => {
    if (!(await checkOwner(db, viewer))) return refuse(ownerOnly);
    await db.query("UPDATE workspaces SET name = $2, slug = $3 WHERE id = $1", [
      viewer.workspaceId,
      name,
      slug,
    ]);
    return { ok: true };
  });
}

export async function deleteOrganization(
  db: Db,
  viewer: Viewer,
  typedName: string,
): Promise<Result> {
  return inTransaction(db, async () => {
    // Serialize just the deletions. Under READ COMMITTED the following queries
    // see the previous deletion before deciding whether another is safe.
    await db.query("SELECT pg_advisory_xact_lock(hashtext('upkeep.delete-organization'))");
    const current = await checkOwner(db, viewer);
    if (!current) return refuse(ownerOnly);
    if (typedName !== current.name) return refuse("Enter the exact organization name.");
    const args = [viewer.workspaceId];
    const other = await db.query("SELECT 1 FROM workspaces WHERE id <> $1 LIMIT 1", args);
    if (!isHosted() && !other.rows.length) return refuse("You can't delete the last organization.");
    // OAuth reference IDs are text. Everything else follows workspace foreign keys.
    await db.query("DELETE FROM oauth_consents WHERE reference_id = $1", args);
    await db.query("DELETE FROM oauth_access_tokens WHERE reference_id = $1", args);
    await db.query("DELETE FROM oauth_refresh_tokens WHERE reference_id = $1", args);
    await db.query("DELETE FROM workspaces WHERE id = $1", args);
    return { ok: true };
  });
}
