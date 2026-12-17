// What the MCP tools do with each table of the database, so that data a
// migration adds can't be left out by accident: an integration test
// (test/integration/mcp-coverage.integration.ts) compares this map with the
// tables of a migrated database, and fails on a table that isn't here and on
// an entry whose table is gone.
//
// covered:  tools return this table's data; names the ones that do.
// excluded: no tool returns it, and why.
// pending:  a tool is planned; the number of its ticket. A table stays
//           pending until that ticket is done, even when a tool already reads
//           part of it, and the ticket then names its tools here.
//
// The check works by table. A new column in a covered table isn't caught:
// whoever adds one has to decide whether a tool should return it. Views are
// left out, because they only show data from the tables here.

export type TableCoverage = { covered: string[] } | { excluded: string } | { pending: number };

const SIGN_IN = "sign-in and connected apps";
const MEMBERS = "who belongs to the organization";
const DELIVERY = "notification delivery";
const JOB_QUEUE = "the server's job queue";
const FEEDS = "feed bookkeeping";

export const TABLE_COVERAGE: Record<string, TableCoverage> = {
  // Hosts
  hosts: { covered: ["list_hosts", "get_host"] },
  snapshots: { covered: ["get_host", "list_changes"] },
  host_fact_state: { covered: ["list_images", "get_host"] },
  host_inventory_state: { covered: ["find_package", "list_hosts", "get_host", "list_packages"] },
  host_software: {
    covered: ["find_package", "get_finding_status", "list_packages", "list_changes"],
  },
  software_versions: {
    covered: ["find_package", "get_finding_status", "list_packages", "list_changes"],
  },
  host_listeners: { covered: ["list_listening_ports", "list_changes"] },
  host_services: { covered: ["list_services", "list_changes"] },
  host_users: { covered: ["list_host_users", "list_changes"] },
  host_identities: { excluded: "machine ids, used only to recognize a host that enrolls again" },
  listening_sockets: {
    excluded: "a copy per snapshot of the sockets in host_listeners, which is the one to read",
  },

  // Docker and images
  host_docker: { covered: ["get_host", "list_swarm_services"] },
  host_containers: { covered: ["list_containers", "list_changes"] },
  host_images: { covered: ["list_images", "get_host", "list_changes"] },
  container_images: { covered: ["list_images"] },
  swarm_clusters: { covered: ["list_swarm_services"] },
  swarm_services: { covered: ["list_swarm_services", "list_changes"] },
  image_sbom_state: { covered: ["list_images", "get_image_vulnerabilities"] },
  image_sbom_scores: { covered: ["list_images", "get_image_vulnerabilities"] },
  image_sbom_vulns: { covered: ["get_image_vulnerabilities", "get_finding_status"] },
  image_software: {
    covered: ["find_package", "get_image_vulnerabilities", "list_packages"],
  },

  // Vulnerabilities
  findings: {
    covered: [
      "list_top_vulnerabilities",
      "get_host_remediation",
      "get_finding_status",
      "list_resolved",
    ],
  },
  finding_periods: { covered: ["get_vulnerability_trends"] },
  cves: { covered: ["get_vulnerability", "list_top_vulnerabilities"] },
  advisories: { covered: ["get_vulnerability"] },
  advisory_affected: { covered: ["get_vulnerability"] },
  software_vulnerabilities: { covered: ["get_vulnerability"] },
  distro_releases: { covered: ["list_attention_items", "get_image_vulnerabilities"] },
  advisory_changes: { excluded: FEEDS },
  feed_sync_state: { excluded: FEEDS },

  // Agents
  agents: { covered: ["list_agents"] },
  agent_hosts: { covered: ["list_agents"] },
  agent_refusals: { covered: ["list_agents"] },
  agent_credentials: { excluded: "agent credentials" },
  enrollment_tokens: { excluded: "agent credentials" },

  // Alerts, reports and notifications
  alert_instances: { covered: ["list_alerts"] },
  alert_rules: { covered: ["list_alerts"] },
  reports: { covered: ["list_reports", "get_report"] },
  report_schedules: { covered: ["list_reports"] },
  alert_events: { excluded: DELIVERY },
  alert_digest_items: { excluded: DELIVERY },
  alert_rule_channels: { excluded: DELIVERY },
  report_schedule_channels: { excluded: DELIVERY },
  notification_channels: { excluded: DELIVERY },
  notifications: { excluded: DELIVERY },
  notification_deliveries: { excluded: DELIVERY },
  notification_delivery_attempts: { excluded: DELIVERY },

  // The organization and its people
  workspaces: { excluded: "the organization's settings" },
  workspace_members: { excluded: MEMBERS },
  workspace_invitations: { excluded: MEMBERS },
  users: { excluded: MEMBERS },
  mcp_calls: { excluded: "the log of MCP calls itself" },

  // Sign-in
  accounts: { excluded: SIGN_IN },
  sessions: { excluded: SIGN_IN },
  verifications: { excluded: SIGN_IN },
  jwks: { excluded: SIGN_IN },
  throttles: { excluded: SIGN_IN },
  api_tokens: { excluded: SIGN_IN },
  oauth_access_tokens: { excluded: SIGN_IN },
  oauth_client_assertions: { excluded: SIGN_IN },
  oauth_client_resources: { excluded: SIGN_IN },
  oauth_clients: { excluded: SIGN_IN },
  oauth_consents: { excluded: SIGN_IN },
  oauth_refresh_tokens: { excluded: SIGN_IN },
  oauth_resources: { excluded: SIGN_IN },

  // The server's own bookkeeping
  river_job: { excluded: JOB_QUEUE },
  river_leader: { excluded: JOB_QUEUE },
  river_notification: { excluded: JOB_QUEUE },
  river_queue: { excluded: JOB_QUEUE },
  schema_migrations: { excluded: "which migrations have run" },
};

// What's wrong with the map for a database with these tables; empty when
// each table has an entry and each entry a table.
export function coverageProblems(
  tables: string[],
  coverage: Record<string, TableCoverage> = TABLE_COVERAGE,
): string[] {
  const existing = new Set(tables);

  return [
    ...tables
      .filter((t) => !Object.hasOwn(coverage, t))
      .map((t) => `${t}: not in TABLE_COVERAGE (src/lib/mcp/coverage.ts); add it there`),
    ...Object.keys(coverage)
      .filter((t) => !existing.has(t))
      .map((t) => `${t}: in TABLE_COVERAGE, but the database has no such table`),
  ];
}
