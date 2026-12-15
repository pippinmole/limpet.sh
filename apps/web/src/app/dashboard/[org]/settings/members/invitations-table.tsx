"use client";

import { useState } from "react";

import { ActionDialog } from "@/components/action-dialog";
import { DataTable } from "@/components/data-table/data-table";
import { DataTableColumnHeader } from "@/components/data-table/data-table-column-header";
import { dataTableColumnHelper } from "@/components/data-table/features";
import { Button } from "@/components/ui/button";
import { useViewer } from "@/components/viewer-context";
import type { InvitationRow } from "@/lib/organizations/invitations";
import { ROLE_LABELS } from "@/lib/roles";
import { formatDateTime } from "@/lib/time";

import { cancelInvitation, resendInvitation } from "./actions";

function InvitationActions({ item, canResend }: { item: InvitationRow; canResend: boolean }) {
  const { slug, isOwner } = useViewer();
  const [dialog, setDialog] = useState<"cancel" | "resend" | null>(null);

  if (item.role === "owner" && !isOwner) return null;

  const resend = dialog === "resend";

  return (
    <div className="flex justify-end gap-2">
      {canResend && (
        <Button variant="outline" size="sm" onClick={() => setDialog("resend")}>
          Re-send
        </Button>
      )}
      <Button variant="outline" size="sm" onClick={() => setDialog("cancel")}>
        Cancel
      </Button>
      <ActionDialog
        open={dialog !== null}
        onOpenChange={(open) => !open && setDialog(null)}
        title={resend ? "Re-send invitation?" : "Cancel invitation?"}
        description={
          resend
            ? `Send the same link to ${item.email} for another seven days.`
            : `The link sent to ${item.email} will stop working.`
        }
        actionLabel={resend ? "Re-send invitation" : "Cancel invitation"}
        destructive={!resend}
        run={() => (resend ? resendInvitation : cancelInvitation)(slug, item.id)}
      />
    </div>
  );
}

const col = dataTableColumnHelper<InvitationRow>();

export function InvitationsTable({
  invitations,
  canResend,
}: {
  invitations: InvitationRow[];
  canResend: boolean;
}) {
  const columns = col.columns([
    col.accessor("email", {
      header: ({ column }) => <DataTableColumnHeader column={column} title="Email" />,
      enableHiding: false,
      meta: { className: "lg:w-full lg:max-w-0" },
    }),
    col.accessor("role", {
      header: ({ column }) => <DataTableColumnHeader column={column} title="Role" />,
      cell: ({ row }) => ROLE_LABELS[row.original.role],
    }),
    col.accessor("expiresAt", {
      header: ({ column }) => <DataTableColumnHeader column={column} title="Expires" />,
      cell: ({ row }) => (
        <span className="whitespace-nowrap">
          {formatDateTime(row.original.expiresAt.toISOString())}
        </span>
      ),
    }),
    col.display({
      id: "actions",
      enableHiding: false,
      cell: ({ row }) => <InvitationActions item={row.original} canResend={canResend} />,
    }),
  ]);

  return (
    <DataTable
      columns={columns}
      data={invitations}
      getRowId={(row) => row.id}
      searchPlaceholder="Search invitations"
      initialSorting={[{ id: "expiresAt", desc: true }]}
    />
  );
}
