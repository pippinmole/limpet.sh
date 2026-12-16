"use client";

import { EllipsisIcon, PlusIcon } from "@limpet/ui/lib/chatcn-icons";
import { useState } from "react";

import { ActionDialog } from "@/components/action-dialog";
import { useRowAction } from "@/components/notifications/shared";
import { adminOnly, useViewer } from "@/components/viewer-context";
import { Button } from "@/components/ui/button";
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
} from "@limpet/ui/components/chatcn/menu";
import type { AlertRuleRow } from "@/lib/queries-alerts";
import type { ChannelRow, ScopeHost } from "@/lib/queries-notifications";

import { deleteAlertRule, setAlertRuleEnabled } from "@/app/dashboard/[org]/alert-rule-actions";

import { RuleDialog } from "./rule-dialog";

export type RuleCtx = { channels: ChannelRow[]; hosts: ScopeHost[] };

function RuleActionsControl({ rule, ctx }: { rule: AlertRuleRow; ctx: RuleCtx }) {
  const { slug } = useViewer();
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const toggle = useRowAction();

  return (
    <>
      <Menu>
        <MenuTrigger
          render={
            <Button
              variant="ghost"
              size="icon"
              className="size-8"
              aria-label={`Actions for ${rule.name}`}
            />
          }
        >
          <EllipsisIcon className="size-4" />
        </MenuTrigger>
        <MenuContent align="end">
          <MenuItem onClick={() => setEditing(true)}>Edit</MenuItem>
          <MenuItem
            onClick={() => toggle.run(() => setAlertRuleEnabled(slug, rule.id, !rule.enabled))}
          >
            {rule.enabled ? "Disable" : "Enable"}
          </MenuItem>
          <MenuSeparator />
          <MenuItem className="text-chatcn-red" onClick={() => setDeleting(true)}>
            Delete
          </MenuItem>
        </MenuContent>
      </Menu>
      {editing && (
        <RuleDialog
          key={rule.id}
          open={editing}
          onOpenChange={setEditing}
          rule={rule}
          channels={ctx.channels}
          hosts={ctx.hosts}
        />
      )}
      {toggle.dialog}
      <ActionDialog
        open={deleting}
        onOpenChange={setDeleting}
        title={`Delete ${rule.name}?`}
        description="Its firing alerts resolve without notifying, and its alert history and the delivery log are kept. Pending digest items are dropped."
        actionLabel="Delete"
        destructive
        run={() => deleteAlertRule(slug, rule.id)}
      />
    </>
  );
}

function AddRuleButtonControl(ctx: RuleCtx) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <Button onClick={() => setOpen(true)}>
        <PlusIcon />
        New rule
      </Button>
      {open && <RuleDialog open={open} onOpenChange={setOpen} {...ctx} />}
    </>
  );
}

// Write controls: admins only (docs/MEMBERS.md); the server re-checks.
export const RuleActions = adminOnly(RuleActionsControl);
export const AddRuleButton = adminOnly(AddRuleButtonControl);
