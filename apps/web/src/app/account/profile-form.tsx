"use client";
import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { updateProfile } from "./actions";

export function ProfileForm({ name }: { name: string }) {
  const [state, action, pending] = useActionState(updateProfile, null);

  return (
    <form action={action} className="flex flex-col gap-2">
      <Label htmlFor="name">Display name</Label>
      <div className="flex gap-2">
        <Input
          id="name"
          name="name"
          defaultValue={name}
          maxLength={100}
          autoComplete="name"
          required
        />
        <Button disabled={pending}>Save</Button>
      </div>
      {state && (
        <p className="text-sm" role={state.ok ? "status" : "alert"}>
          {state.message}
        </p>
      )}
    </form>
  );
}
