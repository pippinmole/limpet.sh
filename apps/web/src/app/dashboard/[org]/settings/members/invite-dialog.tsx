"use client";

import { useState } from "react";

import { ActionDialog } from "@/components/action-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useViewer } from "@/components/viewer-context";
import type { Role } from "@/lib/roles";

import { inviteMember } from "./actions";
import { RolePicker } from "./role-picker";

export function InviteButton() {
  const { slug, isOwner } = useViewer();
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Role>("member");

  return (
    <>
      <Button
        onClick={() => {
          setEmail("");
          setRole("member");
          setOpen(true);
        }}
      >
        Invite by email
      </Button>
      <ActionDialog
        open={open}
        onOpenChange={setOpen}
        title="Invite by email"
        description="They'll need to verify this email address to join. A new invitation replaces any previous one."
        actionLabel="Send invitation"
        run={() => inviteMember(slug, { email, role })}
      >
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="invite-email">Email address</Label>
          <Input
            id="invite-email"
            type="email"
            autoComplete="off"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
          />
        </div>
        <RolePicker id="invite-role" value={role} onChange={setRole} allowOwner={isOwner} />
      </ActionDialog>
    </>
  );
}
