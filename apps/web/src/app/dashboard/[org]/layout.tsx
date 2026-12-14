import { cookies } from "next/headers";
import { after } from "next/server";

import { CommandMenu } from "@/components/command-menu";
import { AppSidebar } from "@/components/layout/app-sidebar";
import { Header } from "@/components/layout/header";
import { SidebarProvider } from "@/components/ui/sidebar";
import { ViewerProvider } from "@/components/viewer-context";
import { mayCreateOrganization } from "@/lib/organizations/manage";
import { getOrganizationsFor } from "@/lib/queries-organizations";
import { getNavCounts } from "@/lib/queries-nav";
import { cn } from "@/lib/utils";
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
  const cookieStore = await cookies();
  /** Matches client `sidebar.tsx`: cookie is `"true"` / `"false"`; treat missing as open. */
  const sidebarDefaultOpen = cookieStore.get("sidebar_state")?.value !== "false";

  const user = {
    name: viewer.name || viewer.username || viewer.email.split("@")[0] || viewer.email,
    email: viewer.email,
    role: viewer.role,
  };
  const [counts, organizations, canCreate] = await Promise.all([
    getNavCounts(viewer.workspaceId),
    getOrganizationsFor(viewer.userId),
    mayCreateOrganization(viewer),
  ]);

  return (
    <ViewerProvider slug={viewer.slug} role={viewer.role}>
      <div className="border-grid flex flex-1 flex-col">
        <SidebarProvider defaultOpen={sidebarDefaultOpen}>
          <AppSidebar
            user={user}
            counts={counts}
            organizations={organizations}
            canCreate={canCreate}
          />
          <div
            id="content"
            className={cn(
              "flex h-full w-full min-w-0 flex-col",
              "has-[div[data-layout=fixed]]:h-svh",
              "group-data-[scroll-locked=1]/body:h-full",
              "has-[data-layout=fixed]:group-data-[scroll-locked=1]/body:h-svh",
            )}
          >
            <Header />
            {children}
          </div>
          <CommandMenu hasSwarm={counts.hasSwarm} />
        </SidebarProvider>
      </div>
    </ViewerProvider>
  );
}
