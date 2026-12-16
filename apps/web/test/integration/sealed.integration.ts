import { afterAll, expect, mock, test } from "bun:test";
import {
  actAs,
  createUser,
  signIn,
  addMember,
  createWorkspace,
  testPool,
  cleanup,
} from "./harness";
mock.module("next/cache", () => ({ revalidatePath: () => {} }));
const { createChannel, updateChannel, rotateChannelSecret } =
  await import("@/app/dashboard/[org]/notification-actions");
const { getChannels } = await import("@/lib/queries-notifications");

afterAll(cleanup);
test("channels encrypt all secrets and admin-visible endpoints; blank edits keep secrets", async () => {
  process.env.LIMPET_SECRETS_KEY = Buffer.alloc(32, 3).toString("base64");
  const user = await createUser();
  const w = await createWorkspace();

  await addMember(w.id, user.id, "owner");
  actAs(await signIn(user));
  const channels: Record<string, Record<string, string>> = {
    email: {
      host: "smtp.example.org",
      password: "hidden-password",
      username: "u",
      to: "me@test.example",
      from: "you@test.example",
    },
    webhook: { url: "https://example.org/hidden-url" },
    ntfy: { topic: "hidden-topic", token: "hidden-token" },
  };

  for (const [type, values] of Object.entries(channels)) {
    const res = await createChannel(w.slug, { name: type, type, values });

    if (!res.ok) throw Error(JSON.stringify(res));

    const current = async () =>
      (
        await testPool.query("SELECT config,secrets FROM notification_channels WHERE id=$1", [
          res.id,
        ])
      ).rows[0];
    const row = await current();

    expect(JSON.stringify(row)).not.toContain("hidden-");
    expect(Object.values(row.secrets)).toHaveLength(1);
    expect(Object.values(row.secrets)[0]).toMatch(/^sealed:v1:/);
    expect(
      await updateChannel(w.slug, res.id, {
        name: type,
        values: { ...values, password: "", token: "" },
      }),
    ).toEqual({ ok: true });
    expect((await current()).secrets).toEqual(row.secrets);

    if (type === "webhook") {
      expect((await rotateChannelSecret(w.slug, res.id, "secret")).ok).toBeTrue();
      expect((await current()).secrets.secret).toMatch(/^sealed:v1:/);
    }
  }

  const admin = await getChannels(w.id, true);

  expect(admin.find((c) => c.type === "webhook")?.config.url).toBe(channels.webhook.url);
  expect(admin.find((c) => c.type === "ntfy")?.config.topic).toBe(channels.ntfy.topic);
  expect(JSON.stringify(await getChannels(w.id))).not.toContain("hidden-");
});
