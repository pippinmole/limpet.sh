import { describe, expect, test } from "bun:test";

import { roleChanges } from "./role-change";

const labels = (...args: Parameters<typeof roleChanges>) =>
  roleChanges(...args).map((c) => [c.role, c.menuLabel]);

describe("roleChanges", () => {
  test("an administrator switches people between administrator and member", () => {
    expect(labels("jane", "member", false)).toEqual([["admin", "Make administrator…"]]);
    expect(labels("jane", "admin", false)).toEqual([["member", "Make member…"]]);
    expect(labels("jane", "owner", false)).toEqual([]);
  });

  test("an owner can also make someone an owner", () => {
    expect(labels("jane", "member", true)).toEqual([
      ["admin", "Make administrator…"],
      ["owner", "Make owner…"],
    ]);
    expect(labels("jane", "admin", true)).toEqual([
      ["member", "Make member…"],
      ["owner", "Make owner…"],
    ]);
  });

  test("taking an owner's role away reads as a loss, not a promotion", () => {
    const changes = roleChanges("jane", "owner", true);

    expect(changes.map((c) => [c.role, c.menuLabel])).toEqual([
      ["admin", "Change from owner to administrator…"],
      ["member", "Change from owner to member…"],
    ]);

    for (const c of changes) {
      expect(c.title).toBe("Remove jane as an owner?");
      expect(c.description).toStartWith("They'll lose their owner rights");
      expect(c.actionLabel).toBe("Remove as owner");
      expect(c.destructive).toBe(true);
    }
  });
});
