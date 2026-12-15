import Link from "next/link";
import { LogOutButton } from "@/components/layout/log-out-button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { emailConfigured } from "@/lib/email";
import { getOrganizationsFor } from "@/lib/queries-organizations";
import { requireAccount } from "@/lib/viewer";
import { BrandMark } from "../login/auth-shell";
import { DeleteAccountDialog } from "./delete-account-dialog";
import { EmailForm } from "./email-form";
import { OrganizationsList } from "./organizations-list";
import { ProfileForm } from "./profile-form";

export const metadata = { title: "Account" };

export default async function AccountPage() {
  const account = await requireAccount();
  const organizations = await getOrganizationsFor(account.userId);

  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col gap-5 px-4 py-8">
      <header className="flex items-center justify-between text-sm">
        <BrandMark />
        <LogOutButton />
      </header>
      <h1 className="text-2xl font-semibold">Your account</h1>
      <Card>
        <CardHeader>
          <CardTitle>Profile</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <ProfileForm name={account.name} />
          <Link className="text-sm font-medium hover:underline" href="/change-password">
            Change password
          </Link>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Email address</CardTitle>
        </CardHeader>
        <CardContent>
          <EmailForm
            email={account.email}
            verified={account.emailVerified}
            configured={emailConfigured()}
          />
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Organizations</CardTitle>
        </CardHeader>
        <CardContent>
          <OrganizationsList organizations={organizations} />
        </CardContent>
      </Card>
      <div className="self-start">
        <DeleteAccountDialog />
      </div>
    </main>
  );
}
