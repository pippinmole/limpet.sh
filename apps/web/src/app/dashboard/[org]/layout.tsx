import { after } from "next/server";

import { DashboardShell } from "@/components/layout/dashboard-shell";
import { rememberOrganization, requireViewer } from "@/lib/viewer";

interface Props {
  children: React.ReactNode;
  params: Promise<{ org: string }>;
}

export default async function OrganizationLayout({ children, params }: Props) {
  // Signed out, disabled, or still on a temporary password: redirected here,
  // before anything renders. Not a member: not found. Pages check again
  // themselves: a layout doesn't re-render on navigation between them.
  const viewer = await requireViewer((await params).org);

  after(() => rememberOrganization(viewer));

  return <DashboardShell viewer={viewer}>{children}</DashboardShell>;
}
