"use client";

import {
  CircleCheckIcon,
  ChevronDownIcon,
  EllipsisIcon,
  PlusIcon,
  CircleXIcon,
} from "@upkeep/ui/lib/chatcn-icons";
import { Spinner } from "@upkeep/ui/components/chatcn/spinner";
import { useState, useTransition } from "react";

import { ActionDialog } from "@/components/action-dialog";
import { ChannelIcon } from "@/components/brand/channel-icon";
import { DataTable } from "@/components/data-table/data-table";
import { DataTableColumnHeader } from "@/components/data-table/data-table-column-header";
import { dataTableColumnHelper } from "@/components/data-table/features";
import { DeliveryError } from "@/components/response-body";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
} from "@upkeep/ui/components/chatcn/menu";
import { CHANNEL_TYPES, channelTarget, channelType } from "@/lib/notifiers";
import type { ChannelRow } from "@/lib/queries-notifications";
import { relativeTime } from "@/lib/time";
import { adminOnly, useViewer } from "@/components/viewer-context";

import {
  deleteChannel,
  sendTestNotification,
  setChannelEnabled,
  type TestResult,
} from "@/app/dashboard/[org]/notification-actions";
import { ChannelDialog } from "./channel-dialog";
import {
  channelTypeIcon,
  DeliveryStatusBadge,
  EnabledBadge,
  useRowAction,
} from "@/components/notifications/shared";

const TYPE_OPTIONS = CHANNEL_TYPES.map((t) => ({ value: t.type, label: t.label }));

function TestResultDialog({
  open,
  onOpenChange,
  pending,
  result,
  error,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  pending: boolean;
  result: TestResult | null;
  error: string | null;
}) {
  const ok = result?.status === "delivered";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Test notification</DialogTitle>
          <DialogDescription>
            Sent by the worker through the same path as real alerts.
          </DialogDescription>
        </DialogHeader>
        {pending ? (
          <p className="flex items-center gap-2 text-sm">
            <Spinner className="size-4" /> Sending…
          </p>
        ) : error ? (
          <p className="text-chatcn-red text-sm">{error}</p>
        ) : result ? (
          <div className="flex flex-col gap-2 text-sm">
            <p className="flex items-center gap-2 font-medium">
              {ok ? (
                <CircleCheckIcon className="text-success size-4" />
              ) : (
                <CircleXIcon className="text-chatcn-red size-4" />
              )}
              {ok
                ? "Delivered"
                : result.status === "failed"
                  ? "Failed"
                  : "Still pending (is the worker running?)"}
              {result.statusCode !== null && (
                <span className="text-chatcn-fg-muted font-normal">HTTP {result.statusCode}</span>
              )}
            </p>
            {result.error && <DeliveryError error={result.error} defaultOpen />}
          </div>
        ) : null}
        <DialogFooter>
          <Button onClick={() => onOpenChange(false)}>Close</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ChannelActionsControl({ channel }: { channel: ChannelRow }) {
  const { slug } = useViewer();
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [testOpen, setTestOpen] = useState(false);
  const [test, setTest] = useState<{ result: TestResult | null; error: string | null }>({
    result: null,
    error: null,
  });
  const [testing, startTest] = useTransition();
  const toggle = useRowAction();

  function runTest() {
    setTest({ result: null, error: null });
    setTestOpen(true);
    startTest(async () => {
      const res = await sendTestNotification(slug, channel.id);

      setTest(res.ok ? { result: res, error: null } : { result: null, error: res.error });
    });
  }

  return (
    <>
      <Menu>
        <MenuTrigger
          render={
            <Button variant="ghost" size="icon" className="size-8" aria-label="Channel actions" />
          }
        >
          <EllipsisIcon className="size-4" />
        </MenuTrigger>
        <MenuContent align="end">
          <MenuItem onClick={runTest}>Send test</MenuItem>
          <MenuItem onClick={() => setEditing(true)}>Edit</MenuItem>
          <MenuItem
            onClick={() => toggle.run(() => setChannelEnabled(slug, channel.id, !channel.enabled))}
          >
            {channel.enabled ? "Disable" : "Enable"}
          </MenuItem>
          <MenuSeparator />
          <MenuItem
            className="text-chatcn-red data-[highlighted]:text-chatcn-red [&>svg]:text-chatcn-red!"
            onClick={() => setDeleting(true)}
          >
            Delete
          </MenuItem>
        </MenuContent>
      </Menu>
      {editing && (
        <ChannelDialog
          key={channel.id}
          open={editing}
          onOpenChange={setEditing}
          channel={channel}
        />
      )}
      {toggle.dialog}
      <ActionDialog
        open={deleting}
        onOpenChange={setDeleting}
        title={`Delete ${channel.name}?`}
        description={
          channel.ruleCount > 0
            ? `It is used by ${channel.ruleCount} ${channel.ruleCount === 1 ? "rule" : "rules"}, which will stop sending here. The delivery log is kept.`
            : "The delivery log is kept."
        }
        actionLabel="Delete"
        destructive
        run={() => deleteChannel(slug, channel.id)}
      />
      <TestResultDialog
        open={testOpen}
        onOpenChange={setTestOpen}
        pending={testing}
        result={test.result}
        error={test.error}
      />
    </>
  );
}

const col = dataTableColumnHelper<ChannelRow>();

const columns = col.columns([
  col.accessor("name", {
    header: ({ column }) => <DataTableColumnHeader column={column} title="Name" />,
    enableHiding: false,
    cell: ({ row }) => <span className="font-medium">{row.original.name}</span>,
  }),
  col.accessor("type", {
    header: ({ column }) => <DataTableColumnHeader column={column} title="Type" />,
    filterFn: "arrHas",
    cell: ({ row }) => (
      <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
        <ChannelIcon type={row.original.type} className="text-chatcn-fg-muted size-4 shrink-0" />
        {channelType(row.original.type)?.label ?? row.original.type}
      </span>
    ),
  }),
  col.accessor((c) => channelTarget(c.type, c.config), {
    id: "target",
    header: ({ column }) => <DataTableColumnHeader column={column} title="Destination" />,
    cell: ({ getValue }) => (
      <span className="block max-w-80 truncate font-mono text-xs" title={getValue()}>
        {getValue() || "—"}
      </span>
    ),
  }),
  col.accessor("enabled", {
    header: ({ column }) => <DataTableColumnHeader column={column} title="Status" />,
    cell: ({ row }) => <EnabledBadge enabled={row.original.enabled} />,
  }),
  col.accessor("ruleCount", {
    header: ({ column }) => <DataTableColumnHeader column={column} title="Rules" />,
    cell: ({ row }) => <span className="tabular-nums">{row.original.ruleCount}</span>,
  }),
  col.accessor((c) => (c.lastDeliveryAt ? Date.parse(c.lastDeliveryAt) : 0), {
    id: "lastDelivery",
    header: ({ column }) => <DataTableColumnHeader column={column} title="Last delivery" />,
    cell: ({ row }) =>
      row.original.lastStatus ? (
        <span className="inline-flex items-center gap-2 whitespace-nowrap">
          <DeliveryStatusBadge status={row.original.lastStatus as TestResult["status"]} />
          <span className="text-chatcn-fg-muted">{relativeTime(row.original.lastDeliveryAt)}</span>
        </span>
      ) : (
        <span className="text-chatcn-fg-muted">Never</span>
      ),
  }),
  col.display({
    id: "actions",
    enableHiding: false,
    cell: ({ row }) => <ChannelActions channel={row.original} />,
  }),
]);

// The menu lists every type in the generated registry (CHANNEL_TYPES) and
// opens the schema-driven ChannelDialog for it, so a new type needs at most
// an icon in channelTypeIcon.
function AddChannelButtonControl() {
  const [type, setType] = useState<string | null>(null);

  return (
    <>
      <Menu>
        <MenuTrigger render={<Button />}>
          <PlusIcon />
          Add channel
          <ChevronDownIcon />
        </MenuTrigger>
        <MenuContent align="end">
          {CHANNEL_TYPES.map((t) => {
            const Icon = channelTypeIcon(t.type);

            return (
              <MenuItem key={t.type} onClick={() => setType(t.type)}>
                <Icon />
                {t.label}
              </MenuItem>
            );
          })}
        </MenuContent>
      </Menu>
      {type && (
        <ChannelDialog key={type} open onOpenChange={(o) => !o && setType(null)} type={type} />
      )}
    </>
  );
}

export function ChannelsTable({ channels }: { channels: ChannelRow[] }) {
  return (
    <DataTable
      columns={columns}
      data={channels}
      getRowId={(c) => c.id}
      searchPlaceholder="Search channels"
      facets={
        TYPE_OPTIONS.length > 1 ? [{ columnId: "type", title: "Type", options: TYPE_OPTIONS }] : []
      }
      emptyMessage="No channels match."
    />
  );
}

// Write controls: admins only (docs/MEMBERS.md); the server re-checks.
const ChannelActions = adminOnly(ChannelActionsControl);

export const AddChannelButton = adminOnly(AddChannelButtonControl);
