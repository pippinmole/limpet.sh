import * as enrollment from "@/app/dashboard/[org]/actions";
import * as rules from "@/app/dashboard/[org]/alert-rule-actions";
import * as manage from "@/app/dashboard/[org]/manage-actions";
import * as notify from "@/app/dashboard/[org]/notification-actions";
import * as general from "@/app/dashboard/[org]/settings/general/actions";
import * as integrations from "@/app/dashboard/[org]/settings/integrations/actions";
import * as members from "@/app/dashboard/[org]/settings/members/actions";

import type { Bravo, Organization } from "./fixture";

type Ids = Organization["ids"];
// A null entry is a static page, a key names a private id. Repository,
// package and CVE names deliberately resolve in both organizations.
export const PAGE_PARAMS: Record<string, keyof Ids | null | { shared: string }> = {
  "/": null,
  "/agents": null,
  "/alerts": null,
  "/alerts/log": null,
  "/attention": null,
  "/hosts": null,
  "/hosts/[hostId]": "host",
  "/hosts/[hostId]/containers": "host",
  "/hosts/[hostId]/history": "host",
  "/hosts/[hostId]/images": "host",
  "/hosts/[hostId]/listeners": "host",
  "/hosts/[hostId]/packages": "host",
  "/hosts/[hostId]/services": "host",
  "/hosts/[hostId]/users": "host",
  "/hosts/[hostId]/vulnerabilities": "host",
  "/images": null,
  "/images/-/[imageId]": "image",
  "/images/[...repo]": { shared: "acme/web" },
  "/packages": null,
  "/packages/[name]": { shared: "openssl" },
  "/reports": null,
  "/reports/[id]": "report",
  "/reports/schedules/[scheduleId]": "schedule",
  "/settings": null,
  "/settings/general": null,
  "/settings/alert-rules": null,
  "/settings/channels": null,
  "/settings/integrations": null,
  "/settings/integrations/activity": null,
  "/settings/integrations/api-tokens": null,
  "/settings/integrations/connected-apps": null,
  "/settings/members": null,
  "/swarm": null,
  "/swarm/[clusterId]": "cluster",
  "/vulnerabilities": null,
  "/vulnerabilities/[vulnKey]": { shared: "CVE-2026-12345" },
};

const channel = { name: "Webhook", type: "webhook", values: { url: "https://example.com/hook" } };
const rule = (ids: Ids): rules.RuleInput => ({
  name: "Reboot",
  condition: { property: "reboot_required", operator: "is_true" },
  hostScope: "selected",
  hostIds: [ids.host],
  channelIds: [ids.channel],
  notifyOnResolve: true,
  digest: false,
  digestIntervalSeconds: 900,
});
const schedule = (ids: Ids) => ({
  name: "Weekly",
  enabled: true,
  cadence: "weekly" as const,
  weekday: 1,
  dayOfMonth: 1,
  hour: 9,
  minute: 0,
  timezone: "UTC",
  channelIds: [ids.channel],
});

type Action = (org: string, alpha: Organization, bravo: Bravo) => Promise<unknown>;
type Case = { run: Action; local?: true; missing?: object | null; hostedRefusal?: string };
const hostedAccountPolicy = "People manage their own accounts in hosted mode.";

// Only actions with no private subject may succeed at Bravo's address.
// Updates use valid Bravo references so validation reaches the foreign row.
export const ACTION_CASES: Record<string, Case> = {
  saveOrganization: {
    run: (o, a) => general.saveOrganization(o, a.workspaceId, { name: "New name", slug: a.slug }),
  },
  leaveCurrentOrganization: { run: (o, a) => general.leaveCurrentOrganization(o, a.workspaceId) },
  removeOrganization: { run: (o, a) => general.removeOrganization(o, a.workspaceId, a.marker) },
  createEnrollmentToken: { local: true, run: (o) => enrollment.createEnrollmentToken(o, "agent") },
  issueEnrollmentToken: { local: true, run: (o) => enrollment.issueEnrollmentToken(o, "agent") },
  getEnrollmentStatus: {
    run: (o, a) => enrollment.getEnrollmentStatus(o, a.marker, new Date().toISOString()),
    missing: { state: "expired" },
  },
  revokeAgent: { run: (o, a) => manage.revokeAgent(o, a.ids.agent) },
  requestAgentRotation: { run: (o, a) => manage.requestAgentRotation(o, a.ids.agent) },
  renameHost: { run: (o, a) => manage.renameHost(o, a.ids.host, "changed") },
  setHostArchived: { run: (o, a) => manage.setHostArchived(o, a.ids.host, true) },
  deleteHost: { run: (o, a) => manage.deleteHost(o, a.ids.host, "web-1") },
  dismissDuplicate: { run: (o, a) => manage.dismissDuplicate(o, a.ids.duplicate) },
  mergeHost: { run: (o, a) => manage.mergeHost(o, a.ids.duplicate, a.ids.host) },
  detachHost: { run: (o, a) => manage.detachHost(o, a.ids.agent, a.ids.host) },
  addRemoteHost: {
    run: (o, a) =>
      manage.addRemoteHost(o, {
        agentId: a.ids.agent,
        address: "db-2",
        port: 22,
        username: "limpet",
        label: "db",
      }),
  },
  confirmHostKey: { run: (o, a) => manage.confirmHostKey(o, a.ids.agent, a.ids.remote, a.marker) },
  removeRemoteTarget: { run: (o, a) => manage.removeRemoteTarget(o, a.ids.agent, a.ids.remote) },
  fetchRemoteTarget: {
    run: (o, a) => manage.fetchRemoteTarget(o, a.ids.agent, a.ids.remote),
    missing: null,
  },
  createAlertRule: {
    run: (o, a) => rules.createAlertRule(o, rule(a.ids)),
    missing: { ok: false, fieldErrors: { channelIds: "Unknown channel", hostIds: "Unknown host" } },
  },
  updateAlertRule: { run: (o, a, b) => rules.updateAlertRule(o, a.ids.rule, rule(b.ids)) },
  setAlertRuleEnabled: { run: (o, a) => rules.setAlertRuleEnabled(o, a.ids.rule, false) },
  deleteAlertRule: { run: (o, a) => rules.deleteAlertRule(o, a.ids.rule) },
  createChannel: { local: true, run: (o) => notify.createChannel(o, channel) },
  updateChannel: { run: (o, a) => notify.updateChannel(o, a.ids.channel, channel) },
  rotateChannelSecret: {
    run: (o, a) => notify.rotateChannelSecret(o, a.ids.channel, "secret"),
    missing: { ok: false, error: "This channel has no such generated secret." },
  },
  setChannelEnabled: { run: (o, a) => notify.setChannelEnabled(o, a.ids.channel, false) },
  deleteChannel: { run: (o, a) => notify.deleteChannel(o, a.ids.channel) },
  sendTestNotification: { run: (o, a) => notify.sendTestNotification(o, a.ids.channel) },
  createReportSchedule: {
    run: (o, a) => notify.createReportSchedule(o, schedule(a.ids)),
    missing: { ok: false, fieldErrors: { channelIds: "Unknown channel" } },
  },
  updateReportSchedule: {
    run: (o, a, b) => notify.updateReportSchedule(o, a.ids.schedule, schedule(b.ids)),
  },
  setReportScheduleEnabled: {
    run: (o, a) => notify.setReportScheduleEnabled(o, a.ids.schedule, false),
  },
  deleteReportSchedule: { run: (o, a) => notify.deleteReportSchedule(o, a.ids.schedule) },
  sendReportNow: { run: (o, a) => notify.sendReportNow(o, a.ids.schedule) },
  createApiToken: {
    local: true,
    run: (o) => integrations.createApiToken(o, { name: "CI", expiry: "30" }),
  },
  revokeApiToken: { run: (o, a) => integrations.revokeApiToken(o, a.ids.token) },
  revokeConnectedApp: { run: (o, a) => integrations.revokeConnectedApp(o, a.ids.consent) },
  inviteMember: {
    run: (o) => members.inviteMember(o, { email: "invalid", role: "member" }),
    missing: { ok: false, error: "Enter a valid email address." },
  },
  cancelInvitation: { run: (o, a) => members.cancelInvitation(o, a.ids.invitation) },
  resendInvitation: { run: (o, a) => members.resendInvitation(o, a.ids.invitation) },
  createMember: {
    hostedRefusal: hostedAccountPolicy,
    local: true,
    run: (o, _a, b) =>
      members.createMember(o, {
        username: b.marker + "_new",
        email: b.marker + "-new@test.example",
        name: "New",
        role: "member",
        password: "test-password",
      }),
  },
  addExistingMember: {
    hostedRefusal: "Invite people by email in hosted mode.",
    local: true,
    run: (o, _a, b) => members.addExistingMember(o, b.existingLogin, "member"),
  },
  setMemberRole: { run: (o, a) => members.setMemberRole(o, a.ids.member, "admin") },
  removeMember: { run: (o, a) => members.removeMember(o, a.ids.member) },
  resetMemberPassword: {
    hostedRefusal: hostedAccountPolicy,
    run: (o, a) => members.resetMemberPassword(o, a.ids.member, "test-password"),
  },
  setMemberDisabled: {
    hostedRefusal: hostedAccountPolicy,
    run: (o, a) => members.setMemberDisabled(o, a.ids.member, true),
  },
  deleteMemberAccount: {
    hostedRefusal: hostedAccountPolicy,
    run: (o, a) => members.deleteMemberAccount(o, a.ids.member),
  },
};

type Route = {
  path: (org: Organization, subject: Organization) => string;
  status: number;
  wrongOrg?: number;
  wrongId?: number;
  post?: true;
  marker?: true;
};
export const ROUTE_CASES: Record<string, Route> = {
  "/dashboard/[org]/hosts/[hostId]/vulnerabilities/export": {
    path: (o, a) => `/dashboard/${o.slug}/hosts/${a.ids.host}/vulnerabilities/export`,
    status: 200,
    wrongOrg: 404,
    wrongId: 404,
    marker: true,
  },
  "/.well-known/oauth-authorization-server/api/auth": {
    path: () => "/.well-known/oauth-authorization-server/api/auth",
    status: 200,
  },
  "/.well-known/oauth-protected-resource/api/mcp": {
    path: () => "/.well-known/oauth-protected-resource/api/mcp",
    status: 200,
  },
  "/api/search": {
    path: (o) => `/api/search?org=${o.slug}&q=web-1`,
    status: 200,
    wrongOrg: 404,
    marker: true,
  },
  "/api/auth/[...all]": { path: () => "/api/auth/get-session", status: 200, marker: true },
  "/api/internal/render/report": {
    path: () => "/api/internal/render/report",
    post: true,
    status: 404,
  },
  "/api/mcp": { path: () => "/api/mcp", post: true, status: 401 },
};

// Shared names must resolve locally. Private IDs and tags must not resolve.
export const TOOL_CASES: Record<string, (org: Organization) => Record<string, unknown>[]> = {
  get_workspace_summary: () => [{}],
  list_attention_items: () => [{}],
  list_top_vulnerabilities: ({ ids }) => [{}, { host: ids.host }],
  get_vulnerability: () => [{ id: "CVE-2026-12345" }],
  list_hosts: () => [{}],
  get_host: ({ ids }) => [{ host: ids.host }, { host: "web-1" }, { host: "db-1" }],
  get_host_remediation: ({ ids }) => [{ host: ids.host }, { host: "web-1" }, { host: "db-1" }],
  list_images: ({ ids }) => [{}, { query: ids.image }, { host: ids.host }, { host: "web-1" }],
  get_image_vulnerabilities: ({ ids, marker }) => [
    { image: ids.image },
    { image: "acme/web:" + marker },
  ],
  find_package: () => [{ name: "openssl" }],
  get_finding_status: ({ ids }) => [
    { host: ids.host, package: "openssl" },
    { image: ids.image, package: "openssl" },
  ],
  list_resolved: ({ ids }) => [{}, { host: ids.host }],
  list_listening_ports: ({ ids }) => [{}, { host: ids.host }, { binding: "all_interfaces" }],
  list_services: ({ ids, marker }) => [
    {},
    { host: ids.host },
    { state: "running" },
    { query: marker },
  ],
  list_packages: ({ ids }) => [{ host: ids.host }, { image: ids.image }],
  list_swarm_services: ({ ids, marker }) => [{}, { cluster: ids.cluster }, { query: marker }],
  list_alerts: ({ ids, marker }) => [
    {},
    { host: ids.host },
    { state: "firing" },
    { query: marker },
  ],
  list_containers: ({ ids, marker }) => [
    {},
    { host: ids.host },
    { state: "running" },
    { query: marker },
  ],
  list_host_users: ({ ids, marker }) => [
    {},
    { host: ids.host },
    { admin_only: true },
    { query: marker },
  ],
  list_agents: ({ marker }) => [{}, { query: marker }, { status: "online" }],
  get_vulnerability_trends: () => [
    { kind: "host", range: "30d" },
    { kind: "image", range: "30d" },
  ],
  list_reports: () => [{}],
  get_report: ({ ids }) => [{}, { id: ids.report }],
  list_changes: ({ ids }) => [
    { kinds: ["packages"] },
    { kinds: ["containers"] },
    { kinds: ["images"] },
    { kinds: ["services"] },
    { kinds: ["ports"] },
    { kinds: ["users"] },
    { kinds: ["swarm_services"] },
    { host: ids.host },
    { host: ids.host, kinds: ["swarm_services"] },
  ],
};
