import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { LogOutButton } from "@/components/layout/log-out-button";
import { landingPath, NO_ORGANIZATION_PATH, requireAccount } from "@/lib/viewer";

import { AuthShell } from "../login/auth-shell";

export const metadata: Metadata = { title: "No organization" };

// Where landingPath sends someone who is in no organization: one they were
// in removed them. Anyone else is sent on to theirs.
export default async function NoOrganizationPage() {
  const account = await requireAccount();
  const landing = await landingPath(account.userId);

  if (landing !== NO_ORGANIZATION_PATH) redirect(landing);

  return (
    <AuthShell
      title="You're not in an organization"
      description={`Signed in as ${account.username ?? account.email}.`}
      footer={
        <div className="flex gap-4">
          <Link href="/account">Account</Link>
          <LogOutButton />
        </div>
      }
    >
      <p className="text-chatcn-fg-muted text-sm">
        Hosts and reports belong to an organization, and this account isn&apos;t in one. Ask an
        owner of the organization to add you back, then reload this page.
      </p>
    </AuthShell>
  );
}
