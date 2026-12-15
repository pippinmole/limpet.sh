import type { Metadata } from "next";

import { SectionHeading } from "@/components/layout/page-header";
import { emailConfigured } from "@/lib/email";
import { getInvitations } from "@/lib/organizations/invitations";
import { getAccountsWithoutOrganization, getMembers } from "@/lib/queries-members";
import { isHosted } from "@/lib/settings";
import { requireViewer } from "@/lib/viewer";

import { AccountsTable } from "./accounts-table";
import { AddExistingButton } from "./add-existing-dialog";
import { AddMemberButton } from "./add-member-dialog";
import { InviteButton } from "./invite-dialog";
import { InvitationsTable } from "./invitations-table";
import { MembersTable } from "./members-table";

export const metadata: Metadata = { title: "Members" };

// The people in this organization. Members see the list; administrators
// manage it, and owners also the accounts in none (docs/MEMBERS.md). An
// account in none is only theirs to add, so only they see Add existing.
export default async function MembersPage({ params }: { params: Promise<{ org: string }> }) {
  const viewer = await requireViewer((await params).org);
  const hosted = isHosted();
  const canInvite = viewer.isAdmin && emailConfigured();
  const [members, accounts, invitations] = await Promise.all([
    getMembers(viewer.workspaceId),
    viewer.isOwner && !hosted ? getAccountsWithoutOrganization() : [],
    viewer.isAdmin ? getInvitations(viewer.workspaceId) : [],
  ]);

  return (
    <div className="flex flex-col gap-8">
      <section className="flex flex-col gap-4">
        <SectionHeading
          description={
            viewer.isAdmin
              ? "People in this organization. Owners and administrators can change anything; members have read-only access."
              : "People in this organization. You have read-only access; ask an administrator to add or change members."
          }
          actions={
            viewer.isAdmin && (
              <>
                {viewer.isOwner && !hosted && <AddExistingButton />}
                {!hosted && <AddMemberButton />}
                {canInvite && <InviteButton />}
              </>
            )
          }
        >
          Members
        </SectionHeading>
        <MembersTable hosted={hosted} members={members} currentUserId={viewer.userId} />
      </section>
      {invitations.length > 0 && (
        <section className="flex flex-col gap-4">
          <SectionHeading description="Invitations expire after seven days. Re-sending renews the same link.">
            Pending invitations
          </SectionHeading>
          <InvitationsTable invitations={invitations} canResend={canInvite} />
        </section>
      )}
      {accounts.length > 0 && (
        <section className="flex flex-col gap-4">
          <SectionHeading description="These people still have an account but can't see anything until you add them back.">
            Accounts in no organization
          </SectionHeading>
          <AccountsTable accounts={accounts} />
        </section>
      )}
    </div>
  );
}
