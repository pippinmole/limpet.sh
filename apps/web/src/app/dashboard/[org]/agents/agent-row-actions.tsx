"use client";

import { BanIcon, KeyRoundIcon, EllipsisIcon } from "@limpet/ui/lib/chatcn-icons";
import { useState } from "react";

import { requestAgentRotation, revokeAgent } from "@/app/dashboard/[org]/manage-actions";
import { ActionDialog } from "@/components/action-dialog";
import { Button } from "@/components/ui/button";
import {
  Menu,
  MenuContent,
  MenuGroup,
  MenuItem,
  MenuLabel,
  MenuSeparator,
  MenuTrigger,
} from "@limpet/ui/components/chatcn/menu";
import type { AgentWithHosts } from "@/lib/queries";
import { formatDate } from "@/lib/time";
import { adminOnly, useViewer } from "@/components/viewer-context";

// Per-agent actions: request a credential rotation (the agent rotates on
// its next push; PROTOCOL.md "Credential rotation") and revoke.
function AgentRowActionsControl({ agent }: { agent: AgentWithHosts }) {
  const { slug } = useViewer();
  const [dialog, setDialog] = useState<"rotate" | "revoke" | null>(null);
  const revoked = agent.status === "revoked";
  const set = (d: typeof dialog) => (open: boolean) => setDialog(open ? d : null);

  return (
    <>
      <Menu modal={false}>
        <MenuTrigger
          render={
            <Button
              variant="ghost"
              size="icon"
              className="size-7"
              aria-label={`Actions for ${agent.name}`}
            />
          }
        >
          <EllipsisIcon className="size-4" />
        </MenuTrigger>
        <MenuContent align="end" className="w-52">
          <MenuGroup>
            <MenuLabel className="truncate">{agent.name}</MenuLabel>
          </MenuGroup>
          <MenuSeparator />
          <MenuItem
            disabled={revoked || !!agent.rotateRequestedAt}
            onClick={() => setDialog("rotate")}
          >
            <KeyRoundIcon />
            {agent.rotateRequestedAt ? "Rotation pending" : "Rotate credentials"}
          </MenuItem>
          <MenuItem
            disabled={revoked}
            onClick={() => setDialog("revoke")}
            className="text-chatcn-red data-[highlighted]:text-chatcn-red [&>svg]:text-chatcn-red!"
          >
            <BanIcon />
            Revoke limpet
          </MenuItem>
        </MenuContent>
      </Menu>

      <ActionDialog
        open={dialog === "rotate"}
        onOpenChange={set("rotate")}
        title={`Rotate credentials for ${agent.name}?`}
        description={
          <>
            <p>
              The limpet gets a new secret the next time it reports in
              {agent.pushIntervalSeconds
                ? ` (every ${Math.round(agent.pushIntervalSeconds / 60) || 1} min)`
                : ""}
              , and saves it to its <code>credentials.json</code>. Nothing on the host is executed:
              the limpet asks for the new secret itself.
            </p>
            <p>
              The old secret stops working once the new one is used, or an hour after the rotation
              at the latest. If you suspect a leak, revoke the limpet and enroll it again.
              {agent.credentialIssuedAt &&
                ` The current secret was issued on ${formatDate(agent.credentialIssuedAt)}.`}
            </p>
            <p>Limpets older than this feature ignore the request; it stays pending.</p>
          </>
        }
        actionLabel="Rotate on next push"
        run={() => requestAgentRotation(slug, agent.id)}
      />
      <ActionDialog
        open={dialog === "revoke"}
        onOpenChange={set("revoke")}
        title={`Revoke ${agent.name}?`}
        description={
          <>
            <p>
              The limpet&apos;s credential is refused from now on: its pushes are rejected and its
              hosts stop updating. This can&apos;t be undone; to monitor the machine again, register
              a new limpet on it (it re-attaches to the existing host and its history).
            </p>
            <p>
              Hosts and their history are kept. Stop or uninstall the limpet on the host yourself.
            </p>
          </>
        }
        actionLabel="Revoke limpet"
        destructive
        run={() => revokeAgent(slug, agent.id)}
      />
    </>
  );
}

// Write controls: admins only (docs/MEMBERS.md); the server re-checks.
export const AgentRowActions = adminOnly(AgentRowActionsControl);
