import { cookies } from "next/headers";

import { CommandMenu } from "@/components/command-menu";
import { AppSidebar } from "@/components/layout/app-sidebar";
import { Header } from "@/components/layout/header";
import { SidebarProvider } from "@/components/ui/sidebar";
import { ViewerProvider } from "@/components/viewer-context";
import { mayCreateOrganization } from "@/lib/organizations/manage";
import { getOrganizationsFor } from "@/lib/queries-organizations";
import { getNavCounts } from "@/lib/queries-nav";
import { cn } from "@/lib/utils";
import type { Viewer } from "@/lib/viewer";

// The dashboard around a page: sidebar (organization switcher, navigation,
// user menu), header and command menu, all for the viewer's organization.
// The app/dashboard/[org] layout renders it for the organization in the address, and
// /account for the one the person used last. It checks nothing: callers pass
// a viewer they already loaded through lib/viewer.ts.
export async function DashboardShell({
  viewer,
  children,
}: {
  viewer: Viewer;
  children: React.ReactNode;
}) {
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
