import { pool } from "./db";

// The systemd services of a workspace's hosts in one query (the MCP tool
// list_services): the open rows of host_services, with the host. Scoped by
// hosts.workspace_id, never per host. A value the agent couldn't read is
// null: state when there was no procfs, start mode and user when a unit file
// wasn't readable (stored as an empty string). A DynamicUser service has no
// user name, so it is flagged dynamicUser instead of being unknown.

export const SERVICE_STATES = ["running", "stopped"] as const;
export type ServiceState = (typeof SERVICE_STATES)[number];

export const START_MODES = ["auto", "manual", "disabled", "static", "masked"] as const;
export type StartMode = (typeof START_MODES)[number];

export type ServiceListRow = {
  hostId: string;
  hostname: string;
  label: string | null;
  name: string;
  displayName: string | null;
  // Null when unknown, including a stored value this tool doesn't know.
  state: ServiceState | null;
  startMode: StartMode | null;
  // The user the service runs as; null when unknown or dynamicUser.
  runAs: string | null;
  dynamicUser: boolean;
  unitFileUnreadable: boolean;
  binaryPath: string | null;
  // The socket, timer or path unit that starts it, when one was found.
  activatedBy: string | null;
  // When these details were first seen: a change to any of them starts it over.
  firstSeenAt: string;
};

export type ServicesQuery = {
  // Only this host, archived or not; otherwise every active host.
  hostId: string | null;
  // Case-insensitive text in the unit name or its description.
  query: string | null;
  state: ServiceState | null;
  startMode: StartMode | null;
  // Exact match on the user; a service with an unknown user matches none.
  runAs: string | null;
  limit: number;
  offset: number;
};

// The services of the hosts asked about, with the values normalised: an
// unknown one is NULL in state_v, start_v and run_v, so a filter can count
// what it couldn't judge. $1 workspace, $2 host, $3 text, $4 state, $5 start
// mode, $6 user.
const BASE = `WITH h AS (
       SELECT id, hostname, label FROM hosts
       WHERE workspace_id = $1
         AND CASE WHEN $2::uuid IS NULL THEN archived_at IS NULL ELSE id = $2 END
     ),
     base AS (
       SELECT h.id AS host_id, h.hostname, h.label, s.row_key, s.name, s.display_name,
              s.binary_path, s.first_seen_at,
              s.attrs->>'activated_by' AS activated_by,
              s.attrs ? 'unreadable' AS unit_file_unreadable,
              coalesce(s.attrs->>'dynamic_user' = 'true', false) AS dynamic_user,
              CASE WHEN s.state IN ('running', 'stopped') THEN s.state END AS state_v,
              CASE WHEN s.start_mode IN ('auto', 'manual', 'disabled', 'static', 'masked')
                   THEN s.start_mode END AS start_v,
              CASE WHEN coalesce(s.run_as, '') <> '' THEN s.run_as END AS run_v,
              -- A user that isn't known. A masked unit can't run, so it has none, and a
              -- DynamicUser one has a user but no name.
              (CASE WHEN coalesce(s.run_as, '') = '' AND NOT coalesce(s.attrs->>'dynamic_user' = 'true', false)
                         AND coalesce(s.start_mode, '') <> 'masked' THEN true ELSE false END) AS run_unknown,
              (($3::text IS NULL OR position(lower($3) IN lower(concat_ws(chr(1), s.name, s.display_name))) > 0)) AS text_ok
       FROM h
       JOIN host_services s ON s.host_id = h.id AND s.removed_at IS NULL
     )`;

export async function getServices(workspaceId: string, q: ServicesQuery) {
  const common = [workspaceId, q.hostId, q.query];
  const matches = `($4::text IS NULL OR state_v = $4::text)
     AND ($5::text IS NULL OR start_v = $5::text)
     AND ($6::text IS NULL OR run_v = $6::text)`;
  // Each service that matches the other filters, or doesn't know a value they
  // need, is counted once: under the first filter it can't be judged by.
  const countsQuery = pool.query<{
    unknown_state: string;
    unknown_start_mode: string;
    unknown_run_as: string;
  }>(
    `${BASE}
     SELECT count(*) FILTER (WHERE $4::text IS NOT NULL AND state_v IS NULL AND text_ok
                               AND (start_v IS NULL OR $5::text IS NULL OR start_v = $5::text)
                               AND (run_unknown OR $6::text IS NULL OR run_v = $6::text)) AS unknown_state,
            count(*) FILTER (WHERE $5::text IS NOT NULL AND start_v IS NULL AND text_ok
                               AND ($4::text IS NULL OR state_v = $4::text)
                               AND (run_unknown OR $6::text IS NULL OR run_v = $6::text)) AS unknown_start_mode,
            count(*) FILTER (WHERE $6::text IS NOT NULL AND run_unknown AND text_ok
                               AND ($4::text IS NULL OR state_v = $4::text)
                               AND ($5::text IS NULL OR start_v = $5::text)) AS unknown_run_as
     FROM base`,
    [...common, q.state, q.startMode, q.runAs],
  );
  const pageQuery = pool.query<{
    host_id: string;
    hostname: string;
    label: string | null;
    row_key: string;
    name: string;
    display_name: string | null;
    state_v: ServiceState | null;
    start_v: StartMode | null;
    run_v: string | null;
    dynamic_user: boolean;
    unit_file_unreadable: boolean;
    binary_path: string | null;
    activated_by: string | null;
    first_seen_at: Date;
    total: string;
  }>(
    `${BASE}
     SELECT host_id, hostname, label, row_key, name, display_name, state_v, start_v, run_v,
            dynamic_user, unit_file_unreadable, binary_path, activated_by, first_seen_at,
            count(*) OVER () AS total
     FROM base
     WHERE text_ok AND ${matches}
     ORDER BY lower(name), lower(coalesce(label, hostname)), host_id, row_key
     LIMIT $7 OFFSET $8`,
    [...common, q.state, q.startMode, q.runAs, q.limit, q.offset],
  );
  const [{ rows }, counts] = await Promise.all([pageQuery, countsQuery]);

  return {
    rows: rows.map((r): ServiceListRow => ({
      hostId: r.host_id,
      hostname: r.hostname,
      label: r.label,
      name: r.name,
      displayName: r.display_name,
      state: r.state_v,
      startMode: r.start_v,
      runAs: r.run_v,
      dynamicUser: r.dynamic_user,
      unitFileUnreadable: r.unit_file_unreadable,
      binaryPath: r.binary_path,
      activatedBy: r.activated_by,
      firstSeenAt: r.first_seen_at.toISOString(),
    })),
    total: rows.length ? Number(rows[0].total) : 0,
    // Services that match the other filters but whose value for a filter
    // isn't known, so they can't be said to match or not.
    unknownState: Number(counts.rows[0].unknown_state),
    unknownStartMode: Number(counts.rows[0].unknown_start_mode),
    unknownRunAs: Number(counts.rows[0].unknown_run_as),
  };
}
