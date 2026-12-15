import type { Metadata } from "next";

import { SectionHeading } from "@/components/layout/page-header";
import { requireViewer } from "@/lib/viewer";

import { DeleteOrganizationDialog } from "./delete-organization-dialog";
import { GeneralForm } from "./general-form";
import { LeaveOrganizationDialog } from "./leave-organization-dialog";

export const metadata: Metadata = { title: "General settings" };

export default async function GeneralPage({ params }: { params: Promise<{ org: string }> }) {
  const viewer = await requireViewer((await params).org);
  const org = { workspaceId: viewer.workspaceId, name: viewer.organizationName };

  return (
    <div className="flex w-full max-w-2xl flex-col gap-7">
      <section className="flex flex-col gap-4">
        <SectionHeading
          description={
            viewer.isOwner
              ? "Manage the name and dashboard address everyone uses to find this organization."
              : "Only owners can change the name and dashboard address."
          }
        >
          Organization details
        </SectionHeading>
        <div className="max-w-md">
          <GeneralForm {...org} />
        </div>
      </section>
      <section className="flex flex-col gap-3 border-t pt-5">
        <SectionHeading description="You will lose access to this organization. Your account and other memberships will stay active.">
          Leave organization
        </SectionHeading>
        <LeaveOrganizationDialog {...org} />
      </section>
      {viewer.isOwner && (
        <section className="flex flex-col gap-3 border-t pt-5">
          <SectionHeading description="Permanently remove this organization and all its data for every member. This cannot be undone.">
            Delete organization
          </SectionHeading>
          <DeleteOrganizationDialog {...org} />
        </section>
      )}
    </div>
  );
}
