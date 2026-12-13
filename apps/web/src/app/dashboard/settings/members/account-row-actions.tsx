"use client";

import { Menu, MenuContent, MenuItem, MenuSeparator } from "@upkeep/ui/components/chatcn/menu";
import { useState } from "react";

import { ActionDialog } from "@/components/action-dialog";
import type { AccountRow } from "@/lib/queries-members";
import type { Role } from "@/lib/roles";

import { addExistingMember, deleteMemberAccount } from "./actions";
import { RolePicker } from "./role-picker";
import { DESTRUCTIVE_ITEM, RowMenuTrigger } from "./row-menu-trigger";

// Row menu for an account in no organization. The server refuses anyone
// but an owner.
export function AccountRowActions({ account }: { account: AccountRow }) {
  const [dialog, setDialog] = useState<"add" | "delete" | null>(null);
  const [role, setRole] = useState<Role>("member");
  const who = account.username ?? account.email;
  const close = (open: boolean) => !open && setDialog(null);

  return (
    <>
      <Menu>
        <RowMenuTrigger label={`Actions for ${who}`} />
        <MenuContent align="end">
          <MenuItem onClick={() => setDialog("add")}>Add back…</MenuItem>
          <MenuSeparator />
          <MenuItem className={DESTRUCTIVE_ITEM} onClick={() => setDialog("delete")}>
            Delete account…
          </MenuItem>
        </MenuContent>
      </Menu>

      <ActionDialog
        open={dialog === "add"}
        onOpenChange={close}
        title={`Add ${who} back to this organization?`}
        description={
          account.disabled
            ? "Their account is disabled, so they can't sign in until you enable it."
            : "They sign in with the username and password they already have."
        }
        actionLabel="Add back"
        run={() => addExistingMember(who, role)}
      >
        <RolePicker id={`add-back-role-${account.id}`} value={role} onChange={setRole} />
      </ActionDialog>
      <ActionDialog
        open={dialog === "delete"}
        onOpenChange={close}
        title={`Delete ${who}'s account?`}
        description="Their account and password are deleted for good. Hosts, agents and everything else they set up stay."
        actionLabel="Delete account"
        destructive
        confirmText={who}
        run={() => deleteMemberAccount(account.id)}
      />
    </>
  );
}
