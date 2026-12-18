import type { McpTool } from "./tool";
import { listAttentionItems } from "./tools/attention";
import { listChanges } from "./tools/changes";
import { findPackage } from "./tools/find-package";
import { getFindingStatusTool } from "./tools/finding-status";
import { getHostTool } from "./tools/host";
import { getHostRemediationTool } from "./tools/host-remediation";
import { listAgents } from "./tools/agents";
import { getImageVulnerabilities } from "./tools/image-vulnerabilities";
import { listImages } from "./tools/images";
import { listHosts } from "./tools/hosts";
import { listContainers } from "./tools/containers";
import { listHostUsers } from "./tools/host-users";
import { listPackages } from "./tools/packages";
import { listListeningPorts } from "./tools/listening-ports";
import { getReportTool, listReports } from "./tools/reports";
import { listResolved } from "./tools/resolved";
import { listServices } from "./tools/services";
import { listSwarmServices } from "./tools/swarm-services";
import { listAlerts } from "./tools/alerts";
import { listTopVulnerabilities } from "./tools/top-vulnerabilities";
import { getVulnerabilityTrends } from "./tools/vulnerability-trends";
import { getVulnerability } from "./tools/vulnerability";
import { getWorkspaceSummary } from "./tools/workspace-summary";

// Every MCP tool. Apart from server.ts so that scripts (the generated tool
// reference, docs.ts) can load the tools without sign-in code or a database:
// nothing here may import @/lib/auth.

export const MCP_TOOLS: McpTool[] = [
  getWorkspaceSummary,
  listAttentionItems,
  listTopVulnerabilities,
  getVulnerability,
  listHosts,
  getHostTool,
  getHostRemediationTool,
  listImages,
  getImageVulnerabilities,
  findPackage,
  getFindingStatusTool,
  listResolved,
  listListeningPorts,
  listContainers,
  listServices,
  listHostUsers,
  listPackages,
  listSwarmServices,
  listAgents,
  listAlerts,
  getVulnerabilityTrends,
  listReports,
  getReportTool,
  listChanges,
];
