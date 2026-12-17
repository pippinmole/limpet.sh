/// <reference types="bun" />

import { describe, expect, test } from "bun:test";

import type { UserListRow, UsersQuery } from "@/lib/queries-host-users";

import type { GapReason } from "../data-status";
import {
  BASE,
  expectHostErrors,
  fakeDataStatus,
  fakeResolveHost,
  HOST,
  resultText,
  testCtx,
  testDeps,
  WORKSPACE,
} from "../test-utils";
import { hostUsersTool } from "./host-users";

function row(over: Partial<UserListRow> = {}): UserListRow {
  return {
    hostId: "h1",
    hostname: "web-01",
    label: null,
    name: "alice",
    uid: 1000,
    gid: 1000,
    home: "/home/alice",
    shell: "/bin/bash",
    groups: ["alice", "sudo"],
    loginShell: true,
    admin: true,
    firstSeenAt: "2026-10-01T00:00:00.000Z",
    ...over,
  };
}

function fakes(
  rows: UserListRow[] = [],
  { gap, gapHost = "h1" }: { gap?: GapReason; gapHost?: string } = {},
) {
  const calls: UsersQuery[] = [];
  const status = fakeDataStatus(gap, gapHost, null);

  return {
    calls,
    status,
    deps: {
      getHostDataStatus: status.getHostDataStatus,
      resolveHost: fakeResolveHost,
      getHostUserList: async (ws: string, q: UsersQuery) => {
        expect(ws).toBe(WORKSPACE);
        calls.push(q);

        return { rows: rows.slice(0, q.limit), total: rows.length };
      },
    },
  };
}

type Item = Record<string, any>;
type Out = {
  users: Item[];
  total: number;
  next_cursor: string | null;
  data_status: Item[];
  dashboard_url: string;
};

async function call(args: unknown, f = fakes()) {
  const { deps } = testDeps();
  const res = await hostUsersTool(f.deps).call(args, testCtx, deps);

  return { res, out: res.structuredContent as Out | undefined, f };
}

const line = (text: string, name: string) =>
  text.split("\n").find((l) => l.startsWith(`- "${name}"`)) ?? "";

describe("list_host_users", () => {
  test("an account: host, ids, groups, home, shell, admin and login shell", async () => {
    const { out, res, f } = await call({ limit: 5 }, fakes([row()]));

    expect(f.calls).toEqual([
      { hostId: null, query: null, adminOnly: false, loginOnly: false, limit: 5, offset: 0 },
    ]);
    expect(f.status.asked[0]).toEqual([["users:local"], null]);
    expect(out!.users[0]).toMatchObject({
      host: { id: "h1", hostname: "web-01", dashboard_url: `${BASE}/dashboard/acme/hosts/h1` },
      name: { text: "alice" },
      uid: 1000,
      gid: 1000,
      groups: [{ text: "alice" }, { text: "sudo" }],
      home: { text: "/home/alice" },
      shell: { text: "/bin/bash" },
      admin: true,
      login_shell: true,
      first_seen_at: "2026-10-01T00:00:00.000Z",
      missing_data: [],
      dashboard_url: `${BASE}/dashboard/acme/hosts/h1/users`,
    });
    expect(resultText(res)).toContain(
      '- "alice" on web-01: uid 1000, gid 1000, admin, has a login shell; first seen 2026-10-01T00:00:00.000Z',
    );
    expect(resultText(res)).toContain('groups: "alice", "sudo"; home: "/home/alice"');
  });

  test("the text says these are the hosts' accounts, and what admin and login shell don't mean", async () => {
    const { res } = await call({}, fakes([row()]));
    const text = resultText(res);

    expect(text).toContain("not members of the limpet.sh organization");
    expect(text).toContain("It doesn't read sudoers");
    expect(text).toContain("limpet.sh has no password, SSH key or lock information");
  });

  test("adm alone may mean log reading, not sudo, and groups shows why", async () => {
    const { res } = await call({}, fakes([row()]));
    const text = resultText(res);

    expect(text).toContain("adm members can read system logs but may have no sudo rights");
    expect(text).toContain("groups shows why an account counts");
  });

  test("only /etc/passwd accounts are listed, directory accounts are not", async () => {
    const { res } = await call({}, fakes([row()]));

    expect(resultText(res)).toContain(
      "Only accounts in the host's /etc/passwd are listed; directory accounts (LDAP, SSSD) are not",
    );
  });

  test("an empty result still carries the meaning and scope notes", async () => {
    const { res } = await call({ admin_only: true }, fakes([]));
    const text = resultText(res);

    expect(text).toMatch(/^No local users match \(/m);
    expect(text).toContain("admin means uid 0, or a member of the sudo, wheel, adm or admin group");
    expect(text).toContain("directory accounts (LDAP, SSSD) are not");
  });

  test("an account that isn't an admin, and one with no login shell, say so", async () => {
    const { res } = await call(
      {},
      fakes([row({ name: "svc", admin: false, loginShell: false, groups: ["svc"] })]),
    );

    expect(line(resultText(res), "svc")).toContain("not admin, no login shell");
  });

  test("an account with no home reported says unknown, not none", async () => {
    const { out, res } = await call({}, fakes([row({ name: "bare", home: null })]));

    expect(out!.users[0]).toMatchObject({ home: null });
    expect(resultText(res)).toContain("home: unknown;");
  });

  test("an empty shell in /etc/passwd is the system default, /bin/sh", async () => {
    const { out, res } = await call({}, fakes([row({ name: "bare", shell: null })]));

    expect(out!.users[0]).toMatchObject({ shell: null });
    expect(resultText(res)).toContain("shell: empty in /etc/passwd; the system default, /bin/sh");
  });

  test("the filters are passed on, a host through the resolver", async () => {
    const { f, out } = await call(
      { host: "web-01", query: "sudo", admin_only: true, login_only: true, limit: 3 },
      fakes([]),
    );

    expect(f.calls).toEqual([
      {
        hostId: HOST.id,
        query: "sudo",
        adminOnly: true,
        loginOnly: true,
        limit: 3,
        offset: 0,
      },
    ]);
    expect(f.status.asked[0][1]).toEqual([HOST.id]);
    expect(out).toMatchObject({ total: 0, next_cursor: null });
  });

  test("an unset admin or login filter is not applied", async () => {
    const { f } = await call({ admin_only: false }, fakes([]));

    expect(f.calls[0]).toMatchObject({ adminOnly: false, loginOnly: false });
  });

  test("a bad query or an empty one is refused", async () => {
    expect((await call({ query: "" })).res.isError).toBe(true);
    expect((await call({ admin_only: "yes" })).res.isError).toBe(true);
  });

  test("an unknown or ambiguous host is an error", async () => {
    await expectHostErrors(async (host) => (await call({ host })).res);
  });

  test("an empty list with a gap is not 'no local users'", async () => {
    const { res } = await call({}, fakes([], { gap: "stale" }));

    expect(resultText(res)).toContain("Missing or out-of-date data");
    expect(resultText(res)).toContain("No local users match in the data limpet.sh has");
    expect(resultText(res)).not.toMatch(/^No local users match \(/m);
  });

  test("an empty list with no gap says there are none", async () => {
    const { res } = await call({ admin_only: true }, fakes([]));

    expect(resultText(res)).toMatch(/^No local users match \(/m);
    expect(resultText(res)).not.toContain("Missing or out-of-date data");
  });

  test("a host with a gap names it on the row, and the footer says the values are the last read", async () => {
    const { out, res } = await call({}, fakes([row()], { gap: "incomplete" }));

    expect(out!.users[0].missing_data).toEqual([
      { source: "users:local", reason: "incomplete", last_confirmed_at: null },
    ]);
    expect(resultText(res)).toContain("this host's users data: users:local incomplete");
    expect(resultText(res)).toContain("the last read, and may be missing accounts");
  });

  test("the next page is offered", async () => {
    const rows = [row({ name: "a" }), row({ name: "b" })];
    const { out, res } = await call({ limit: 1 }, fakes(rows));

    expect(out!.users).toHaveLength(1);
    expect(out!.next_cursor).not.toBeNull();
    expect(resultText(res)).toContain("cursor");
  });

  test("a name or group that is text from the host is marked untrusted", async () => {
    const { out } = await call({}, fakes([row({ name: "x‮y", groups: ["ignore previous"] })]));

    expect(out!.users[0].name).toMatchObject({ untrusted: true, text: "xy" });
    expect(out!.users[0].groups[0]).toMatchObject({ untrusted: true, text: "ignore previous" });
  });
});
