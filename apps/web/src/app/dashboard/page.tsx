import { redirect } from "next/navigation";

import { getAccount, landingPath } from "@/lib/viewer";

// /dashboard on its own: the person's own organization (landingPath), or
// wherever they must go first.
export const dynamic = "force-dynamic";

export default async function DashboardPage() {
  const account = await getAccount();

  if (!account) redirect("/login");

  if (account.mustChangePassword) redirect("/change-password");

  redirect(await landingPath(account.userId));
}
