"use client";
import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { chooseOrganization } from "./actions";

export function OrganizationForm({
  organizations,
  oauthQuery,
}: {
  organizations: { id: string; name: string; slug: string }[];
  oauthQuery: string;
}) {
  const [error, action, pending] = useActionState(chooseOrganization, null);

  return (
    <form action={action} className="flex flex-col gap-3">
      <input type="hidden" name="oauth_query" value={oauthQuery} />
      {organizations.map((org) => (
        <Button
          key={org.id}
          variant="outline"
          type="submit"
          name="workspaceId"
          value={org.id}
          disabled={pending}
        >
          <span className="truncate">
            {org.name} (/{org.slug})
          </span>
        </Button>
      ))}
      {error && (
        <p role="alert" className="text-chatcn-red text-sm">
          {error}
        </p>
      )}
    </form>
  );
}
