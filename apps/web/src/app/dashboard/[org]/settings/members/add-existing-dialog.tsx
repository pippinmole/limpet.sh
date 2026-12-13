"use client";

import { Spinner } from "@upkeep/ui/components/chatcn/spinner";
import { useState, useTransition } from "react";

import { FieldError } from "@/components/notifications/shared";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useViewer } from "@/components/viewer-context";
import type { Role } from "@/lib/roles";

import { addExistingMember } from "./actions";
import { RolePicker } from "./role-picker";

// Adds someone who already has an account, with no new password.
export function AddExistingButton() {
  const { slug } = useViewer();
  const [open, setOpen] = useState(false);
  const [login, setLogin] = useState("");
  const [role, setRole] = useState<Role>("member");
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();

  function change(next: boolean) {
    if (pending) return;

    setOpen(next);

    if (next) {
      setLogin("");
      setRole("member");
      setError(undefined);
    }
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();

    if (!login.trim()) {
      setError("Enter a username or email.");

      return;
    }

    setError(undefined);
    startTransition(async () => {
      const res = await addExistingMember(slug, login, role);

      if (res.ok) setOpen(false);
      else setError(res.error);
    });
  }

  return (
    <>
      <Button variant="outline" onClick={() => change(true)}>
        Add existing
      </Button>
      <Dialog open={open} onOpenChange={change}>
        <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
          <form onSubmit={submit} noValidate className="flex flex-col gap-4">
            <DialogHeader className="text-left">
              <DialogTitle>Add existing account</DialogTitle>
              <DialogDescription>
                For someone who already has an account here. They keep their username and password.
              </DialogDescription>
            </DialogHeader>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="existing-login">Username or email</Label>
              <Input
                id="existing-login"
                value={login}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                required
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? "existing-login-error" : undefined}
                onChange={(e) => {
                  setLogin(e.target.value);
                  setError(undefined);
                }}
              />
              <FieldError id="existing-login-error" msg={error} />
            </div>
            <RolePicker id="existing-role" value={role} onChange={setRole} />
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={pending}
                onClick={() => change(false)}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={pending}>
                {pending && <Spinner />}
                {pending ? "Adding…" : "Add to organization"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
