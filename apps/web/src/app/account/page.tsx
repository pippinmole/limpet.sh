import { DashboardShell } from "@/components/layout/dashboard-shell";
import { LogOutButton } from "@/components/layout/log-out-button";
import { PageHeader } from "@/components/layout/page-header";
import { getOrganizationsFor } from "@/lib/queries-organizations";
import { lastUsedViewer, requireAccount } from "@/lib/viewer";
import { AuthShell } from "../login/auth-shell";
import { AccountSections } from "./account-sections";

export const metadata = { title: "Account" };

// The signed-in person's own account, whatever organizations they are in.
// With one they can use, inside its dashboard (the one used last, without
// recording this visit as a use). With none, on its own like the other pages
// outside an organization.
export default async function AccountPage({
  searchParams,
}: {
  searchParams: Promise<{ suspended?: string }>;
}) {
  const { suspended } = await searchParams;
  const account = await requireAccount();
  const [organizations, viewer] = await Promise.all([
    getOrganizationsFor(account.userId),
    lastUsedViewer(account.userId),
  ]);
  const paused = organizations.find((o) => o.slug === suspended);
  const sections = (
    <>
      {paused && (
        <p role="alert">
          {paused.name} is suspended. Contact the installation administrator for help.
        </p>
      )}
      <AccountSections account={account} organizations={organizations} />
    </>
  );

  if (!viewer) {
    return (
      <AuthShell
        title="Your account"
        description={`Signed in as ${account.username ?? account.email}.`}
        footer={<LogOutButton />}
        className="max-w-2xl"
      >
        {sections}
      </AuthShell>
    );
  }

  return (
    <DashboardShell viewer={viewer}>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <PageHeader
          title="Account"
          description="Your profile, email address and organizations."
          className="border-b px-4 py-6 sm:px-6"
        />
        <main className="flex min-w-0 flex-1 flex-col px-4 py-4 sm:px-6 sm:py-6">
          <div className="max-w-3xl">{sections}</div>
        </main>
      </div>
    </DashboardShell>
  );
}
