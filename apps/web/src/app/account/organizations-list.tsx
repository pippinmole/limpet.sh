"use client";
import { useActionState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { orgPath } from "@/lib/organizations/path";
import { ROLE_LABELS } from "@/lib/roles";
import type { Organization } from "@/lib/queries-organizations";
import { leave } from "./actions";

function Membership({ org }: { org: Organization }) {
  const [state, action, pending] = useActionState(leave, null);

  return (
    <li className="py-3">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <Link className="font-medium break-words hover:underline" href={orgPath(org.slug)}>
            {org.name}
          </Link>
          <p className="text-chatcn-fg-muted text-sm">{ROLE_LABELS[org.role]}</p>
        </div>
        <form action={action}>
          <input type="hidden" name="slug" value={org.slug} />
          <Button variant="outline" size="sm" disabled={pending} aria-label={"Leave " + org.name}>
            Leave
          </Button>
        </form>
      </div>
      {state && (
        <p className="text-chatcn-red mt-2 text-sm" role="alert">
          {state.error}
        </p>
      )}
    </li>
  );
}

export function OrganizationsList({ organizations }: { organizations: Organization[] }) {
  if (!organizations.length)
    return <p className="text-chatcn-fg-muted text-sm">You are not in any organizations.</p>;

  return (
    <ul className="divide-chatcn-border divide-y">
      {organizations.map((org) => (
        <Membership key={org.slug} org={org} />
      ))}
    </ul>
  );
}
