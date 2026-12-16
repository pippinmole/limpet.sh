"use client";

import { ActionDialog } from "@/components/action-dialog";
import { useViewer } from "@/components/viewer-context";
import type { AccountRow } from "@/lib/queries-members";

import { deleteMemberAccount } from "./actions";

// Deletes the account itself, for a member or someone in no organization.
// Opened from the row menu in both tables on this page.
export function DeleteAccountDialog({
  account,
  open,
  onOpenChange,
}: {
  account: AccountRow;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { slug } = useViewer();
  const who = account.username ?? account.email;

  return (
    <ActionDialog
      open={open}
      onOpenChange={onOpenChange}
      title={`Delete ${who}'s account?`}
      description="Their account, password and API tokens are deleted for good, so they can't be added back. Hosts, limpets and everything else they set up stay."
      actionLabel="Delete account"
      destructive
      confirmText={who}
      run={() => deleteMemberAccount(slug, account.id)}
    />
  );
}
