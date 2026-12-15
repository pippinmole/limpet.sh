import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { mayCreateOrganization } from "@/lib/organizations/manage";
import { requireAccount } from "@/lib/viewer";

import { AuthShell } from "../login/auth-shell";
import { NewOrganizationForm } from "./new-organization-form";

export const metadata: Metadata = { title: "New organization" };

export default async function NewOrganizationPage() {
  const account = await requireAccount();

  if (!(await mayCreateOrganization(account))) notFound();

  return (
    <AuthShell
      title="New organization"
      description="Create a separate space for your servers, reports and members. You will be its first owner."
      footer={
        <Link href="/" className="hover:underline">
          Cancel
        </Link>
      }
    >
      <NewOrganizationForm />
    </AuthShell>
  );
}
