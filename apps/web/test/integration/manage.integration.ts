/// <reference types="bun" />

import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, mock, test } from "bun:test";
import type { PoolClient } from "pg";

import { actAs, addMember, createUser, createWorkspace, signIn, testPool } from "./harness";
import { startApp, type AppServer } from "./app-server";
import {
  cleanupOrganizations,
  seedTwoOrganizations,
  snapshotOf,
  type Organization,
} from "./tenancy/fixture";

mock.module("next/cache", () => ({ revalidatePath: () => {} }));
const { getAccount, viewerForMembership } = await import("@/lib/viewer");
const { createOrganization, updateOrganization, deleteOrganization, mayCreateOrganization } =
  await import("@/lib/organizations/manage");
const { createNewOrganization } = await import("@/app/new/actions");
const { saveOrganization, removeOrganization, leaveCurrentOrganization } =
  await import("@/app/dashboard/[org]/settings/general/actions");

let app: AppServer;
let alpha: Organization;
let bravo: Organization;
const flag = process.env.SW_MULTIPLE_ORGANIZATIONS;
const created: string[] = [];

beforeAll(async () => {
  process.env.SW_MULTIPLE_ORGANIZATIONS = "true";
  ({ alpha, bravo } = await seedTwoOrganizations());
  app = await startApp();
}, 60000);
afterAll(async () => {
  await app?.stop();

  if (flag === undefined) delete process.env.SW_MULTIPLE_ORGANIZATIONS;
  else process.env.SW_MULTIPLE_ORGANIZATIONS = flag;

  await testPool.query("DELETE FROM workspaces WHERE slug=ANY($1)", [created]);
  await cleanupOrganizations();
});

async function run<T>(change: (db: PoolClient) => Promise<T>) {
  const db = await testPool.connect();

  try {
    return await change(db);
  } finally {
    db.release();
  }
}

async function owner(org: Organization) {
  actAs(org.cookie);
  const account = await getAccount();

  if (!account) throw new Error("Expected an account");

  return account;
}

async function viewer(org: Organization, user = org.owner.id) {
  const v = await viewerForMembership(user, { workspaceId: org.workspaceId });

  if (!v) throw new Error("Expected a membership");

  return v;
}

test("creation is opt-in for owners and every request checks it", async () => {
  const account = await owner(alpha);
  const input = { name: "Client", slug: "client-" + randomUUID().slice(0, 8) };

  created.push(input.slug);
  expect((await app.get("/new", alpha.cookie)).status).toBe(200);
  process.env.SW_MULTIPLE_ORGANIZATIONS = "false";

  try {
    expect(await mayCreateOrganization(account)).toBe(false);
    expect(await createNewOrganization(input)).toMatchObject({ ok: false });
  } finally {
    process.env.SW_MULTIPLE_ORGANIZATIONS = "true";
  }

  const admin = await createUser();

  await addMember(alpha.workspaceId, admin.id, "admin");
  const cookie = await signIn(admin);

  actAs(cookie);
  expect((await app.get("/new", cookie)).status).toBe(404);
  expect(await createNewOrganization(input)).toMatchObject({ ok: false });
  actAs(null);
  expect(await createNewOrganization(input)).toMatchObject({ ok: false });
});

test("concurrent claims give one owner and one address conflict", async () => {
  const a = await owner(alpha);
  const b = await owner(bravo);
  const input = { name: "Client", slug: "client-" + randomUUID().slice(0, 8) };

  created.push(input.slug);
  const results = await Promise.all(
    [a, b].map((account) => run((db) => createOrganization(db, account, input))),
  );
  const winner = results.findIndex((r) => r.ok);

  expect(winner).toBeGreaterThanOrEqual(0);
  expect(results[1 - winner]).toEqual({ ok: false, error: "That address is taken." });
  expect(await viewerForMembership([a, b][winner].userId, { slug: input.slug })).toMatchObject({
    role: "owner",
    organizationName: input.name,
  });
  expect(await run((db) => createOrganization(db, a, { ...input, slug: "api" }))).toMatchObject({
    ok: false,
  });
  const v = await viewer(alpha);

  expect(await run((db) => updateOrganization(db, v, input))).toEqual({
    ok: false,
    error: "That address is taken.",
  });
});

test("a demoted owner cannot create, rename, move or delete", async () => {
  const user = await createUser();

  await addMember(alpha.workspaceId, user.id, "owner");
  actAs(await signIn(user));
  const account = await getAccount();
  const v = await viewer(alpha, user.id);

  await testPool.query(
    "UPDATE workspace_members SET role='admin' WHERE user_id=$1 AND workspace_id=$2",
    [user.id, alpha.workspaceId],
  );
  const input = { name: "Moved", slug: "moved-" + randomUUID().slice(0, 8) };

  created.push(input.slug);
  expect(await run((db) => createOrganization(db, account!, input))).toMatchObject({ ok: false });
  expect(await run((db) => updateOrganization(db, v, input))).toMatchObject({ ok: false });
  expect(await run((db) => deleteOrganization(db, v, v.organizationName))).toMatchObject({
    ok: false,
  });
  expect(await saveOrganization(v.slug, v.workspaceId, input)).toMatchObject({ ok: false });
  expect(await removeOrganization(v.slug, v.workspaceId, v.organizationName)).toMatchObject({
    ok: false,
  });
  expect(await leaveCurrentOrganization(v.slug, v.workspaceId)).toEqual({ ok: true });
  expect(await viewerForMembership(user.id, { slug: v.slug })).toBeNull();
});

test("moving changes the address immediately and deletion clears private data only", async () => {
  const v = await viewer(alpha);
  const input = { name: "North Star", slug: "north-" + randomUUID().slice(0, 8) };

  actAs(alpha.cookie);
  expect(await saveOrganization(v.slug, v.workspaceId, input)).toEqual({
    ok: true,
    slug: input.slug,
  });
  expect((await app.get("/dashboard/" + v.slug, alpha.cookie)).status).toBe(404);
  expect((await app.get("/dashboard/" + input.slug, alpha.cookie)).status).toBe(200);
  const moved = await viewer(alpha);

  expect(moved.organizationName).toBe(input.name);
  expect(await removeOrganization(input.slug, v.workspaceId, input.name + " ")).toMatchObject({
    ok: false,
  });
  await testPool.query(
    `WITH refresh AS (
       INSERT INTO oauth_refresh_tokens (token, client_id, user_id, reference_id, scopes, expires_at)
       VALUES ($1, $1, $2, $3, '[]', now()) RETURNING id)
     INSERT INTO oauth_access_tokens (token, client_id, user_id, reference_id, scopes, expires_at, refresh_id)
     SELECT $1, $1, $2, $3, '[]', now(), id FROM refresh`,
    [alpha.marker, alpha.ids.member, v.workspaceId],
  );
  const before = await snapshotOf(bravo);

  expect(await removeOrganization(input.slug, v.workspaceId, input.name)).toEqual({ ok: true });
  expect(await snapshotOf(bravo)).toBe(before);
  const { rows } = await testPool.query<{
    table_name: string;
  }>(`SELECT table_name FROM information_schema.columns
      WHERE table_schema = 'public' AND column_name = 'workspace_id'`);

  expect(rows.length).toBeGreaterThan(0);

  for (const { table_name } of rows) {
    expect(
      (await testPool.query(`SELECT 1 FROM "${table_name}" WHERE workspace_id=$1`, [v.workspaceId]))
        .rows,
      table_name,
    ).toEqual([]);
  }

  for (const table of ["oauth_consents", "oauth_refresh_tokens", "oauth_access_tokens"]) {
    expect(
      (await testPool.query(`SELECT 1 FROM ${table} WHERE reference_id=$1`, [v.workspaceId])).rows,
      table,
    ).toEqual([]);
  }

  expect((await testPool.query("SELECT 1 FROM users WHERE id=$1", [v.userId])).rowCount).toBe(1);
});

test("concurrent deletions always leave one organization", async () => {
  const orgs = await Promise.all([createWorkspace(), createWorkspace()]);
  const users = await Promise.all([createUser(), createUser()]);
  const viewers = await Promise.all(
    orgs.map(async (org, i) => {
      await addMember(org.id, users[i].id, "owner");

      return viewerForMembership(users[i].id, { slug: org.slug });
    }),
  );
  // Both connections see just the two test rows. The updatable view routes
  // deletes to the real table without risking the install's seeded workspace.
  const results = await Promise.all(
    viewers.map((v) =>
      run(async (db) => {
        await db.query(
          `CREATE TEMP VIEW workspaces AS SELECT * FROM public.workspaces WHERE id IN ('${orgs[0].id}', '${orgs[1].id}')`,
        );

        try {
          return await deleteOrganization(db, v!, v!.organizationName);
        } finally {
          await db.query("DROP VIEW pg_temp.workspaces");
        }
      }),
    ),
  );

  expect(results.filter((r) => r.ok)).toHaveLength(1);
  expect(results.find((r) => !r.ok)).toEqual({
    ok: false,
    error: "You can't delete the last organization.",
  });
});
