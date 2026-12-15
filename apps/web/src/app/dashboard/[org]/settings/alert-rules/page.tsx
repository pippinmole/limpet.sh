import type { Metadata } from "next";

import { SectionHeading } from "@/components/layout/page-header";
import { ALERTS_URL, NotificationSettingsLink } from "@/components/notifications/links";
import { OrgLink } from "@/components/org-link";
import { getAlertRules } from "@/lib/queries-alerts";
import { getChannels, getScopeHosts } from "@/lib/queries-notifications";
import { requireViewer } from "@/lib/viewer";

import { AddRuleButton } from "./rule-actions";
import { RulesTable } from "./rules-table";

export const metadata: Metadata = { title: "Alert rules" };

export default async function AlertRulesPage({ params }: { params: Promise<{ org: string }> }) {
  const { workspaceId } = await requireViewer((await params).org);
  const [rules, channels, hosts] = await Promise.all([
    getAlertRules(workspaceId),
    getChannels(workspaceId),
    getScopeHosts(workspaceId),
  ]);

  return (
    <div className="flex flex-col gap-4">
      <SectionHeading
        description={
          <>
            Each rule is a condition on your hosts (a listening port, a package, a vulnerability, a
            host that stopped reporting…). It fires once when a host starts matching and resolves
            when it stops. See what is firing under{" "}
            <OrgLink
              href={ALERTS_URL}
              className="text-chatcn-fg font-medium underline underline-offset-4"
            >
              Alerts
            </OrgLink>
            ; where notifications go is set up in <NotificationSettingsLink />.
          </>
        }
        actions={<AddRuleButton channels={channels} hosts={hosts} />}
      >
        Alert rules
      </SectionHeading>
      <RulesTable rules={rules} channels={channels} hosts={hosts} />
    </div>
  );
}
