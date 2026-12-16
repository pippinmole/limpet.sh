// Roles (docs/MEMBERS.md). Client-safe: no server imports.
//
// owner  - everything an admin can, plus rename, change the address, delete
//          the organization and manage owners.
// admin  - full access: every write in the dashboard, plus Members.
// member - read-only: sees everything in the workspace, changes nothing
//          (except their own password).
//
// The server enforces this (lib/viewer.ts requireAdmin, called by every
// mutating server action); the client only uses it to hide or disable
// controls.

export const ROLES = ["owner", "admin", "member"] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_LABELS: Record<Role, string> = {
  owner: "Owner",
  admin: "Administrator",
  member: "Member",
};

export const ROLE_DESCRIPTIONS: Record<Role, string> = {
  owner: "Full access, plus the organization's name, address and owners.",
  admin: "Full access: hosts, limpets, channels, alerts, reports and members.",
  member: "Read-only: sees everything, changes nothing.",
};

export function isRole(v: unknown): v is Role {
  return typeof v === "string" && (ROLES as readonly string[]).includes(v);
}

// Owners and admins can make changes; members can't.
export function canAdminister(role: Role): boolean {
  return role === "owner" || role === "admin";
}

// Shown when a member reaches a write they can't make (server-side refusal).
export const ADMIN_ONLY_MESSAGE = "Only administrators can make changes.";
