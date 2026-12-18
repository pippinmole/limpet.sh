import { PlugIcon } from "@limpet/ui/lib/chatcn-icons";
import type { Metadata } from "next";

import { EmptyState } from "@/components/empty-state";
import { SectionDescription } from "@/components/layout/page-header";
import { OrgLink } from "@/components/org-link";
import { Button } from "@/components/ui/button";
import { getConnectedApps } from "@/lib/queries-integrations";
import { requireViewer } from "@/lib/viewer";

import { INTEGRATIONS_URL } from "../links";
import { ConnectedAppsTable } from "./connected-apps-table";

export const metadata: Metadata = { title: "Connected apps" };

// The OAuth clients users have allowed to read the workspace. Admins see
// and revoke everyone's; members their own (getConnectedApps and the
// revoke action enforce it).
export default async function ConnectedAppsPage({ params }: { params: Promise<{ org: string }> }) {
  const viewer = await requireViewer((await params).org);
  const apps = await getConnectedApps(viewer);

  return (
    <div className="flex flex-col gap-4">
      <SectionDescription>
        {viewer.isAdmin
          ? "Apps anyone on this install has allowed to read the workspace. Revoking one signs it out: its next call fails and it has to ask again."
          : "Apps you've allowed to read the workspace. Revoking one signs it out: its next call fails and it has to ask again."}
      </SectionDescription>
      {apps.length === 0 ? (
        <EmptyState
          icon={PlugIcon}
          size="section"
          title="No connected apps"
          description={
            viewer.isAdmin
              ? "Apps appear here when someone authorizes them in the browser."
              : "Apps appear here when you authorize them in the browser."
          }
          action={
            <Button asChild variant="outline">
              <OrgLink href={INTEGRATIONS_URL}>How to connect</OrgLink>
            </Button>
          }
        />
      ) : (
        <ConnectedAppsTable apps={apps} isAdmin={viewer.isAdmin} currentUserId={viewer.userId} />
      )}
    </div>
  );
}
