import { afterAll, test, expect } from "bun:test";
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
const { getMcpViewer, requireActionViewer, ForbiddenError } = await import("@/lib/viewer");

afterAll(cleanup);
test("a suspension redirects members only and refuses actions and MCP for that organization", async () => {
  const first = await createWorkspace(),
    second = await createWorkspace();
  const u = await createUser();
  const cookie = await signIn(u);

  actAs(cookie);

  for (const org of [first, second]) await addMember(org.id, u.id, "owner");

  const claims = { sub: u.id, azp: u.username, limpet_org: first.id };

  await testPool.query(
    "INSERT INTO oauth_clients(client_id,user_id,name,redirect_uris) VALUES ($1,$2,$1,'[]')",
    [u.username, u.id],
  );
  await testPool.query(
    `INSERT INTO oauth_consents(client_id,user_id,reference_id,scopes) VALUES ($1,$2,$3,'["read"]')`,
    [u.username, u.id, first.id],
  );
  expect(await getMcpViewer(claims)).not.toBeNull();
  await testPool.query("UPDATE workspaces SET suspended_at=now() WHERE id=$1", [first.id]);
  expect(await getMcpViewer(claims)).toBeNull();
  await expect(requireActionViewer(first.slug)).rejects.toThrow(ForbiddenError);
  expect((await requireActionViewer(second.slug)).workspaceId).toBe(second.id);
  const app = await startApp();

  try {
    const path = "/dashboard/" + first.slug + "/hosts";
    const r = await app.get(path, cookie);

    expect(r.status).toBe(307);
    expect(r.headers.get("location")).toBe("/account?suspended=" + first.slug);
    expect((await app.get(path, await signIn(await createUser()))).status).toBe(404);
    expect((await app.get("/dashboard/" + second.slug + "/hosts", cookie)).status).toBe(200);
  } finally {
    await app.stop();
  }
}, 30000);
