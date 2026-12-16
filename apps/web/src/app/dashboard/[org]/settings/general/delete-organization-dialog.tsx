"use client";

import { Spinner } from "@limpet/ui/components/chatcn/spinner";
import { useState, useTransition } from "react";

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useViewer } from "@/components/viewer-context";

import { removeOrganization } from "./actions";

export function DeleteOrganizationDialog({
  workspaceId,
  name,
}: {
  workspaceId: string;
  name: string;
}) {
  const { slug } = useViewer();
  const [typed, setTyped] = useState("");
  const [error, setError] = useState("");
  const [pending, startTransition] = useTransition();

  function remove(e: React.FormEvent) {
    e.preventDefault();

    if (typed !== name || pending) return;

    startTransition(async () => {
      const result = await removeOrganization(slug, workspaceId, typed);

      if (result.ok) window.location.replace("/");
      else setError(result.error);
    });
  }

  return (
    <AlertDialog
      onOpenChange={() => {
        setTyped("");
        setError("");
      }}
    >
      <AlertDialogTrigger asChild>
        <Button className="self-start" variant="destructive">
          Delete organization
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete {name}?</AlertDialogTitle>
          <AlertDialogDescription>
            This permanently deletes all data for every member and disconnects every limpet in this
            organization. Your account will remain active.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <form className="flex flex-col gap-4" onSubmit={remove}>
          <div className="flex flex-col gap-2">
            <Label htmlFor="confirm-name" className="block break-words">
              Type <strong>{name}</strong> to confirm.
            </Label>
            <Input
              id="confirm-name"
              autoComplete="off"
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              disabled={pending}
            />
          </div>
          {error && (
            <p role="alert" className="text-chatcn-red text-sm">
              {error}
            </p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
            <Button type="submit" variant="destructive" disabled={pending || typed !== name}>
              {pending && <Spinner />}Delete organization
            </Button>
          </AlertDialogFooter>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  );
}
