"use client";

import { DataTable } from "@/components/data-table/data-table";
import { DataTableColumnHeader } from "@/components/data-table/data-table-column-header";
import { dataTableColumnHelper } from "@/components/data-table/features";
import type { AccountRow } from "@/lib/queries-members";
import { relativeTime } from "@/lib/time";

import { AccountRowActions } from "./account-row-actions";
import { MemberCell } from "./member-cell";
import { memberStatus, MemberStatusBadge } from "./member-status";

const col = dataTableColumnHelper<AccountRow>();

const columns = col.columns([
  // Searches and sorts like the members table's first column.
  col.accessor((a) => `${a.username ?? a.email} ${a.name} ${a.email}`.toLowerCase(), {
    id: "account",
    header: ({ column }) => <DataTableColumnHeader column={column} title="Account" />,
    enableHiding: false,
    meta: { className: "lg:w-full lg:max-w-0" },
    cell: ({ row }) => <MemberCell member={row.original} />,
  }),
  col.accessor(memberStatus, {
    id: "status",
    header: ({ column }) => <DataTableColumnHeader column={column} title="Status" />,
    cell: ({ getValue }) => <MemberStatusBadge status={getValue()} />,
  }),
  col.accessor((a) => Date.parse(a.createdAt), {
    id: "createdAt",
    header: ({ column }) => <DataTableColumnHeader column={column} title="Created" />,
    cell: ({ row }) => (
      <span className="whitespace-nowrap">{relativeTime(row.original.createdAt)}</span>
    ),
  }),
  col.display({
    id: "actions",
    enableHiding: false,
    meta: { className: "w-12 text-right" },
    cell: ({ row }) => <AccountRowActions account={row.original} />,
  }),
]);

// Accounts in no organization, for owners.
export function AccountsTable({ accounts }: { accounts: AccountRow[] }) {
  return (
    <DataTable
      columns={columns}
      data={accounts}
      getRowId={(a) => a.id}
      searchPlaceholder="Search accounts"
      initialSorting={[{ id: "account", desc: false }]}
    />
  );
}
