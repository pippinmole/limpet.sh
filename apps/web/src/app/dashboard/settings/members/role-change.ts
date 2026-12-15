import type { Role } from "@/lib/roles";

// The role changes someone's row menu offers, and how each is put. The
// server decides what's allowed (lib/organizations/membership.ts).
export type RoleChange = {
  role: Role;
  menuLabel: string;
  title: string;
  description: string;
  actionLabel: string;
  destructive?: boolean;
};

const ACCESS = {
  admin: "change everything, including members and their roles",
  member: "see everything but not change anything",
} as const;

export function roleChanges(who: string, current: Role, viewerIsOwner: boolean): RoleChange[] {
  if (current === "owner") {
    if (!viewerIsOwner) return [];

    // Going down from owner, so not "Make administrator".
    return (["admin", "member"] as const).map((role) => ({
      role,
      menuLabel: `Change from owner to ${role === "admin" ? "administrator" : "member"}…`,
      title: `Remove ${who} as an owner?`,
      description: `They'll lose their owner rights and become ${
        role === "admin" ? "an administrator" : "a member"
      }, who can ${ACCESS[role]}${role === "admin" ? ", but not owners" : ""}.`,
      actionLabel: "Remove as owner",
      destructive: true,
    }));
  }

  const other: RoleChange =
    current === "member"
      ? {
          role: "admin",
          menuLabel: "Make administrator…",
          title: `Make ${who} an administrator?`,
          description: `They'll be able to ${ACCESS.admin}, but not owners.`,
          actionLabel: "Make administrator",
        }
      : {
          role: "member",
          menuLabel: "Make member…",
          title: `Make ${who} a member?`,
          description: `They'll be able to ${ACCESS.member}.`,
          actionLabel: "Make member",
        };

  if (!viewerIsOwner) return [other];

  return [
    other,
    {
      role: "owner",
      menuLabel: "Make owner…",
      title: `Make ${who} an owner?`,
      description:
        "They'll have the same rights as you: they can change everything, manage other owners, and change or remove you.",
      actionLabel: "Make owner",
    },
  ];
}
