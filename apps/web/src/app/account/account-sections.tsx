import Link from "next/link";

import { SectionHeading } from "@/components/layout/page-header";
import { emailConfigured } from "@/lib/email";
import type { Organization } from "@/lib/queries-organizations";
import type { Account } from "@/lib/viewer";

import { DeleteAccountDialog } from "./delete-account-dialog";
import { EmailForm } from "./email-form";
import { OrganizationsList } from "./organizations-list";
import { ProfileForm } from "./profile-form";

// The account page's sections, in the style of the organization settings
// pages. The same in the dashboard and on the standalone page.
export function AccountSections({
  account,
  organizations,
}: {
  account: Account;
  organizations: Organization[];
}) {
  return (
    <div className="flex w-full flex-col gap-7">
      <section className="flex flex-col gap-4">
        <SectionHeading description="The name other people in your organizations see.">
          Profile
        </SectionHeading>
        <div className="flex max-w-md flex-col gap-4">
          <ProfileForm name={account.name} />
          <Link className="self-start text-sm font-medium hover:underline" href="/change-password">
            Change password
          </Link>
        </div>
      </section>
      <section className="flex flex-col gap-4 border-t pt-5">
        <SectionHeading description="You can sign in with it, and emails about your account go to it.">
          Email address
        </SectionHeading>
        <div className="max-w-md">
          <EmailForm
            email={account.email}
            verified={account.emailVerified}
            configured={emailConfigured()}
          />
        </div>
      </section>
      <section className="flex flex-col gap-3 border-t pt-5">
        <SectionHeading description="The organizations you belong to, and your role in each.">
          Organizations
        </SectionHeading>
        <OrganizationsList organizations={organizations} />
      </section>
      <section className="flex flex-col gap-3 border-t pt-5">
        <SectionHeading description="Permanently delete your account, ending your access to every organization. This cannot be undone.">
          Delete account
        </SectionHeading>
        <div>
          <DeleteAccountDialog />
        </div>
      </section>
    </div>
  );
}
