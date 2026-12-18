import { SectionHeading } from "@/components/layout/page-header";

import { IntegrationTabs } from "./integration-tabs";

// Settings > Integrations (docs/MCP.md#settings--integrations): connect an
// MCP client such as Claude Code to this install, see and revoke the apps
// that are connected, create API tokens for headless clients, and see what
// they called. Open to members and administrators; each page checks the
// viewer itself.
export default function IntegrationsLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-4">
      <SectionHeading description="Give AI assistants read-only access to this workspace over MCP.">
        Integrations
      </SectionHeading>
      <IntegrationTabs />
      {children}
    </div>
  );
}
