import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import { redirect } from "next/navigation";
import { LogOutButton } from "@/components/layout/log-out-button";
import { oauthOrganizations } from "@/lib/oauth-organization";
import { oauthQueryFrom, type PageSearchParams } from "@/lib/oauth-query";
import { getAccount, needsVerification } from "@/lib/viewer";
import { AuthShell } from "../../login/auth-shell";
import { OrganizationForm } from "./organization-form";

export const metadata = { title: "Choose an organization" };

export default async function OrganizationPage({
  searchParams,
}: {
  searchParams: Promise<PageSearchParams>;
}) {
  const query = oauthQueryFrom(await searchParams);
  const account = await getAccount();

  if (account && needsVerification(account)) redirect("/verify-email");

  if (!account) redirect(query ? `/login?${query}` : "/login");

  if (account.mustChangePassword)
    redirect(`/change-password?next=${encodeURIComponent("/oauth/organization?" + (query ?? ""))}`);

  const valid =
    query && (await verifyOAuthQueryParams(query, process.env.BETTER_AUTH_SECRET ?? ""));
  const orgs = valid ? await oauthOrganizations(account.userId) : [];

  return (
    <AuthShell
      title="Choose an organization"
      description="The app will have access only to the organization you choose."
      footer={<LogOutButton />}
    >
      {!valid || !query ? (
        <p>Request expired. Start the connection again from your app.</p>
      ) : orgs.length ? (
        <OrganizationForm organizations={orgs} oauthQuery={query} />
      ) : (
        <p>You need to join an organization before connecting an app.</p>
      )}
    </AuthShell>
  );
}
