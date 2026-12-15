"use client";

import { Spinner } from "@upkeep/ui/components/chatcn/spinner";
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
import { useViewer } from "@/components/viewer-context";

import { leaveCurrentOrganization } from "./actions";

export function LeaveOrganizationDialog({
  workspaceId,
  name,
}: {
  workspaceId: string;
  name: string;
}) {
  const { slug } = useViewer();
  const [error, setError] = useState("");
  const [pending, startTransition] = useTransition();

  function leave() {
    startTransition(async () => {
      const result = await leaveCurrentOrganization(slug, workspaceId);

      if (result.ok) window.location.replace("/");
      else setError(result.error);
    });
  }

  return (
    <AlertDialog onOpenChange={() => setError("")}>
      <AlertDialogTrigger asChild>
        <Button className="self-start" variant="outline">
          Leave organization
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Leave {name}?</AlertDialogTitle>
          <AlertDialogDescription>
            Your connections and API tokens for this organization will stop working. An
            administrator will need to add you back.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error && (
          <p role="alert" className="text-chatcn-red text-sm">
            {error}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
          <Button variant="destructive" disabled={pending} onClick={leave}>
            {pending && <Spinner />}Leave organization
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
