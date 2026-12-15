import { SendIcon } from "@upkeep/ui/lib/chatcn-icons";
import type { Metadata } from "next";

import { EmptyState } from "@/components/empty-state";
import { SectionHeading } from "@/components/layout/page-header";
import { ALERT_RULES_URL, REPORTS_URL } from "@/components/notifications/links";
import { OrgLink } from "@/components/org-link";
import { requireViewer } from "@/lib/viewer";
import { getChannels } from "@/lib/queries-notifications";

import { AddChannelButton, ChannelsTable } from "./channels-table";

export const metadata: Metadata = { title: "Channels" };

const linkClass = "text-chatcn-fg font-medium underline underline-offset-4";

export default async function ChannelsPage({ params }: { params: Promise<{ org: string }> }) {
  const { workspaceId, isAdmin } = await requireViewer((await params).org);
  const channels = await getChannels(workspaceId, isAdmin);

  return (
    <div className="flex flex-col gap-4">
      <SectionHeading
        description={
          <>
            Where notifications are delivered. What gets sent is decided by your{" "}
            <OrgLink href={ALERT_RULES_URL} className={linkClass}>
              alert rules
            </OrgLink>{" "}
            and{" "}
            <OrgLink href={REPORTS_URL} className={linkClass}>
              report schedules
            </OrgLink>
            . Use &ldquo;Send test&rdquo; to check a channel end to end.
          </>
        }
        // The empty state carries the action when there are no channels.
        actions={channels.length > 0 && <AddChannelButton />}
      >
        Channels
      </SectionHeading>
      {channels.length === 0 ? (
        <EmptyState
          icon={SendIcon}
          title="No channels yet"
          description="A channel is somewhere to send notifications: an email address, an ntfy topic or a webhook. Alert rules and scheduled reports both deliver to channels, so add one first."
          action={<AddChannelButton />}
        />
      ) : (
        <ChannelsTable channels={channels} />
      )}
    </div>
  );
}
