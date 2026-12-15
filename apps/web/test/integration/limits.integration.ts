/// <reference types="bun" />

import { afterEach, expect, test } from "bun:test";
import {
  actAs,
  addMember,
  cleanup,
  createUser,
  createWorkspace,
  signIn,
  testPool,
} from "./harness";

import { startApp } from "./app-server";

const { issueEnrollmentToken, createEnrollmentToken } =
  await import("@/app/dashboard/[org]/actions");

afterEach(cleanup);

test("both enrollment actions refuse a full organization", async () => {
  const admin = await createUser();
  const org = await createWorkspace();

  await addMember(org.id, admin.id, "admin");
  actAs(await signIn(admin));
  await testPool.query("UPDATE workspaces SET host_limit=5 WHERE id=$1", [org.id]);
  await testPool.query(
    "INSERT INTO hosts (workspace_id, hostname) SELECT $1, 'host-' || n FROM generate_series(1,5) n",
    [org.id],
  );
  const error = "This organization has 5 of 5 servers. Archive or delete one to add another.";

  expect(await issueEnrollmentToken(org.slug)).toEqual({ ok: false, error });
  await expect(createEnrollmentToken(org.slug)).rejects.toThrow(error);
  const tokens = await testPool.query("SELECT token FROM enrollment_tokens WHERE workspace_id=$1", [
    org.id,
  ]);

  expect(tokens.rows).toHaveLength(0);
  await testPool.query(
    "UPDATE hosts SET archived_at=now() WHERE workspace_id=$1 AND hostname='host-1'",
    [org.id],
  );
  expect(await issueEnrollmentToken(org.slug)).toMatchObject({
    ok: true,
    token: expect.any(String),
  });
});

test("unlimited organizations have no server limit message", async () => {
  const { getHostUsage, hostLimitMessage } = await import("@/lib/queries-limits");
  const org = await createWorkspace();
  const usage = await getHostUsage(org.id);

  expect(usage).toEqual({ used: 0, limit: null });
  expect(hostLimitMessage(usage)).toBeNull();
});

test("refusals include only the requested organization's machines", async () => {
  const { getRefusals } = await import("@/lib/queries-limits");
  const a = await createWorkspace();
  const b = await createWorkspace();

  for (const org of [a, b]) {
    await testPool.query(
      `WITH added AS (
      INSERT INTO agents (workspace_id,name) VALUES ($1,'agent') RETURNING id
    ) INSERT INTO agent_refusals (agent_id,target_ref,hostname,reason)
      SELECT id,'local',$2,'host_limit' FROM added`,
      [org.id, org.slug],
    );
  }

  expect(await getRefusals(a.id)).toEqual([
    { agentName: "agent", hostname: a.slug, reason: "host_limit", refusedAt: expect.any(Date) },
  ]);
});

test("Hosts and Agents show the limit only when full", async () => {
  const admin = await createUser();
  const org = await createWorkspace();

  await addMember(org.id, admin.id, "admin");
  const cookie = await signIn(admin);

  await testPool.query("INSERT INTO hosts(workspace_id, hostname) VALUES ($1,'demo')", [org.id]);
  const app = await startApp();

  try {
    for (const limit of [null, 1]) {
      await testPool.query("UPDATE workspaces SET host_limit=$1 WHERE id=$2", [limit, org.id]);

      for (const page of ["hosts", "agents"]) {
        const response = await app.get(`/dashboard/${org.slug}/${page}`, cookie);

        expect(response.status).toBe(200);
        const body = await response.text();

        expect(body.includes("Archive or delete one to add another.")).toBe(limit === 1);
      }
    }
  } finally {
    await app.stop();
  }
}, 60000);
