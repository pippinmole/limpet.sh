"use client";

import { Menu, MenuContent, MenuItem, MenuSeparator } from "@limpet/ui/components/chatcn/menu";
import { useState } from "react";

import { ActionDialog } from "@/components/action-dialog";
import { useViewer } from "@/components/viewer-context";
import type { MemberRow } from "@/lib/queries-members";
import type { Role } from "@/lib/roles";

import { type MemberActionResult, removeMember, setMemberDisabled, setMemberRole } from "./actions";
import { DeleteAccountDialog } from "./delete-account-dialog";
import { ResetPasswordDialog } from "./reset-password-dialog";
import { roleChanges } from "./role-change";
import { DESTRUCTIVE_ITEM, RowMenuTrigger } from "./row-menu-trigger";

// A role: changing to that one.
type Dialog = Role | "reset" | "disable" | "remove" | "delete" | null;

// Row menu for owners and admins. The server refuses changes to your own
// account, and an admin's changes to an owner. onChanged runs
// after a change succeeds (the table highlights the row).
export function MemberRowActions({
  member,
  hosted = false,
  onChanged,
}: {
  member: MemberRow;
  hosted?: boolean;
  onChanged?: (id: string) => void;
}) {
  const { isOwner, slug } = useViewer();
  const [dialog, setDialog] = useState<Dialog>(null);
  const who = member.username ?? member.email;
  const changes = roleChanges(who, member.role, isOwner);
  const close = (open: boolean) => !open && setDialog(null);

  const changed = async (p: Promise<MemberActionResult>) => {
    const res = await p;

    if (res.ok) onChanged?.(member.id);

    return res;
  };

  return (
    <>
      <Menu>
        <RowMenuTrigger label={`Actions for ${who}`} />
        <MenuContent align="end">
          {changes.map((c) => (
            <MenuItem key={c.role} onClick={() => setDialog(c.role)}>
              {c.menuLabel}
            </MenuItem>
          ))}
          {!hosted && (
            <>
              <MenuItem onClick={() => setDialog("reset")}>Reset password…</MenuItem>
              <MenuItem onClick={() => setDialog("disable")}>
                {member.disabled ? "Enable…" : "Disable…"}
              </MenuItem>
            </>
          )}
          <MenuSeparator />
          <MenuItem className={DESTRUCTIVE_ITEM} onClick={() => setDialog("remove")}>
            Remove from organization…
          </MenuItem>
          {!hosted && (
            <MenuItem className={DESTRUCTIVE_ITEM} onClick={() => setDialog("delete")}>
              Delete account…
            </MenuItem>
          )}
        </MenuContent>
      </Menu>

      {changes.map((c) => (
        <ActionDialog
          key={c.role}
          open={dialog === c.role}
          onOpenChange={close}
          title={c.title}
          description={c.description}
          actionLabel={c.actionLabel}
          destructive={c.destructive}
          run={() => changed(setMemberRole(slug, member.id, c.role))}
        />
      ))}
      <ResetPasswordDialog
        member={member}
        open={dialog === "reset"}
        onOpenChange={close}
        onDone={() => onChanged?.(member.id)}
      />
      <ActionDialog
        open={dialog === "disable"}
        onOpenChange={close}
        title={member.disabled ? `Enable ${who}?` : `Disable ${who}?`}
        description={
          member.disabled
            ? "They can sign in again with their current password."
            : "They're signed out everywhere and can't sign in until an administrator enables them again."
        }
        actionLabel={member.disabled ? "Enable account" : "Disable account"}
        destructive={!member.disabled}
        run={() => changed(setMemberDisabled(slug, member.id, !member.disabled))}
      />
      <ActionDialog
        open={dialog === "remove"}
        onOpenChange={close}
        title={`Remove ${who} from this organization?`}
        description="They lose access to it, and their API tokens and connected apps stop working. Their account and password stay, but only an owner can add them back. Hosts, limpets and everything else they set up stay too."
        actionLabel="Remove from organization"
        destructive
        confirmText={who}
        run={() => removeMember(slug, member.id)}
      />
      <DeleteAccountDialog account={member} open={dialog === "delete"} onOpenChange={close} />
    </>
  );
}
