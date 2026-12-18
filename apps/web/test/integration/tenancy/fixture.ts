import { createHash, randomUUID } from "node:crypto";
import reportExample from "@/lib/report-snapshot.example.json";
import { addMember, cleanup, createUser, createWorkspace, signIn, testPool } from "../harness";

async function ownerCookie(user: Awaited<ReturnType<typeof createUser>>) {
  if (process.env.LIMPET_HOSTED !== "true") return signIn(user);

  const { authServer } = await import("@/lib/auth");
  const { headers } = await authServer.api.signInEmail({
    body: { email: user.email, password: user.password },
    returnHeaders: true,
  });

  return headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0])
    .join("; ");
}

const one = async (sql: string, ...args: unknown[]): Promise<string> =>
  (await testPool.query<{ id: string }>(sql, args)).rows[0].id;

const images: string[] = [];
const markers: string[] = [];

async function seed(label: string) {
  const marker = label + randomUUID().slice(0, 8);

  markers.push(marker);
  const { id: workspaceId, slug } = await createWorkspace();
  const owner = await createUser();
  const member = await createUser({
    username: marker + "_member",
    email: marker + "-member@test.example",
  });

  if (process.env.LIMPET_HOSTED === "true") {
    await testPool.query("UPDATE users SET email_verified=true WHERE id=ANY($1::uuid[])", [
      [owner.id, member.id],
    ]);
  }

  await addMember(workspaceId, owner.id, "owner");
  await addMember(workspaceId, member.id, "member");
  await testPool.query("UPDATE users SET last_workspace_id=$1 WHERE id=$2", [
    workspaceId,
    owner.id,
  ]);

  const invitation = await one(
    `INSERT INTO workspace_invitations (workspace_id,email,role,inviter_id,expires_at)
       VALUES ($1,$2,'member',$3,now()+interval '1 day') RETURNING id`,
    workspaceId,
    marker + "-invitation@test.example",
    owner.id,
  );
  const host = await one(
    `INSERT INTO hosts (workspace_id,hostname,label,last_seen_at)
    VALUES ($1,'web-1',$2,now()) RETURNING id`,
    workspaceId,
    marker,
  );
  const duplicate = await one(
    `INSERT INTO hosts (workspace_id,hostname,label,duplicate_of)
    VALUES ($1,'web-1',$2,$3) RETURNING id`,
    workspaceId,
    marker + "-duplicate",
    host,
  );
  const agent = await one(
    `INSERT INTO agents (workspace_id,name) VALUES ($1,$2) RETURNING id`,
    workspaceId,
    marker,
  );

  await testPool.query(`INSERT INTO agent_credentials (agent_id,secret_hash) VALUES ($1,$2)`, [
    agent,
    marker,
  ]);
  await testPool.query(`INSERT INTO agent_hosts (agent_id,host_id,mode) VALUES ($1,$2,'local')`, [
    agent,
    host,
  ]);
  await testPool.query(
    `INSERT INTO agent_refusals (agent_id,target_ref,hostname,reason) VALUES ($1,'local',$2,'too_large')`,
    [agent, marker + "-refused"],
  );
  const remote = await one(
    `SELECT substr(mgmt_add_remote_host($1,$2,'db-1',22,'limpet',$3),4) AS id`,
    workspaceId,
    agent,
    marker,
  );

  await testPool.query(`UPDATE agent_hosts SET host_key_pending=$1 WHERE host_id=$2`, [
    marker,
    remote,
  ]);
  await testPool.query(
    `INSERT INTO host_inventory_state (host_id,ecosystem,confirmed_at,changed_at)
     VALUES ($1,'deb',now(),now())`,
    [host],
  );
  const software = await one(
    `INSERT INTO software_versions (ecosystem,distro,release,name,version,arch)
    VALUES ('deb','ubuntu','jammy','openssl',$1,'amd64') RETURNING id`,
    marker,
  );

  await testPool.query(
    `INSERT INTO host_software (host_id,software_id,first_seen_at) VALUES ($1,$2,now())`,
    [host, software],
  );
  await testPool.query(
    `INSERT INTO findings (host_id,kind,dedup_key,vuln_key,source_package,packages,software_ids,installed_version,severity)
    VALUES ($1,'vulnerable_package',$2,'CVE-2026-12345','openssl','{openssl}',ARRAY[$3::bigint],$2,'high')`,
    [host, marker, software],
  );
  await testPool.query(
    `INSERT INTO host_listeners (host_id,transport,proto,local_addr,port,process_name,row_key,row_hash,first_seen_at)
    VALUES ($1,'tcp','tcp','0.0.0.0',8443,$2,$2,$2,now())`,
    [host, marker],
  );
  await testPool.query(
    `INSERT INTO host_containers (host_id,container_id,name,state,privileged,row_key,row_hash,detail_hash,live_hash,first_seen_at)
    VALUES ($1,$2,$2,'running',true,$2,$2,$2,$2,now())`,
    [host, marker],
  );
  await testPool.query(
    `INSERT INTO host_services (host_id,manager,name,display_name,start_mode,state,run_as,row_key,row_hash,first_seen_at)
    VALUES ($1,'systemd',$2,$2,'auto','running','root',$2,$2,now())`,
    [host, marker + ".service"],
  );
  await testPool.query(
    `INSERT INTO host_users (host_id,name,uid,gid,groups,home,login_shell,admin,row_key,row_hash,first_seen_at)
    VALUES ($1,$2,1000,1000,ARRAY[$2],'/home/' || $2,true,true,$2,$2,now())`,
    [host, marker],
  );
  const image = "sha256:" + randomUUID().replaceAll("-", "");

  images.push(image);
  await testPool.query(
    `INSERT INTO container_images (image_id,os,arch,variant) VALUES ($1,'linux','amd64','')`,
    [image],
  );
  await testPool.query(
    `INSERT INTO host_images (host_id,image_id,os,arch,variant,repo_tags,row_key,row_hash,detail_hash,live_hash,first_seen_at)
    VALUES ($1,$2,'linux','amd64','',ARRAY['acme/web:' || $3],$3,$3,$3,$3,now())`,
    [host, image, marker],
  );
  // Older ones that are gone: without them the rows above are a first
  // inventory, which list_changes reports as a count without their names.
  await testPool.query(
    `INSERT INTO host_software (host_id,software_id,first_seen_at,removed_at)
    VALUES ($1,$2,now()-interval '30 days',now()-interval '20 days')`,
    [host, software],
  );
  await testPool.query(
    `INSERT INTO host_containers (host_id,container_id,name,state,row_key,row_hash,detail_hash,live_hash,first_seen_at,removed_at)
    VALUES ($1,'old','old','exited','old','x','x','x',now()-interval '30 days',now()-interval '20 days')`,
    [host],
  );
  await testPool.query(
    `INSERT INTO host_images (host_id,image_id,repo_tags,row_key,row_hash,detail_hash,live_hash,first_seen_at,removed_at)
    VALUES ($1,'old','{old:1}','old','x','x','x',now()-interval '30 days',now()-interval '20 days')`,
    [host],
  );
  await testPool.query(
    `INSERT INTO host_services (host_id,manager,name,row_key,row_hash,first_seen_at,removed_at)
    VALUES ($1,'systemd','old','old','x',now()-interval '30 days',now()-interval '20 days')`,
    [host],
  );
  await testPool.query(
    `INSERT INTO host_listeners (host_id,transport,proto,local_addr,port,row_key,row_hash,first_seen_at,removed_at)
    VALUES ($1,'tcp','tcp','0.0.0.0',1,'old','x',now()-interval '30 days',now()-interval '20 days')`,
    [host],
  );
  await testPool.query(
    `INSERT INTO host_users (host_id,name,uid,gid,home,login_shell,admin,row_key,row_hash,first_seen_at,removed_at)
    VALUES ($1,'old',1,1,NULL,false,false,'old','x',now()-interval '30 days',now()-interval '20 days')`,
    [host],
  );
  const cluster = randomUUID().replaceAll("-", "");

  await testPool.query(
    `INSERT INTO swarm_clusters (workspace_id,cluster_id,last_manager_host_id,confirmed_at,changed_at,first_seen_at)
    VALUES ($1,$2,$3,now(),now(),now()-interval '30 days')`,
    [workspaceId, cluster, host],
  );
  await testPool.query(
    `INSERT INTO host_docker (host_id,swarm_cluster_id,swarm_role,swarm_state,swarm_node_id)
    VALUES ($1,$2,'manager','active',$3)`,
    [host, cluster, marker],
  );
  // The same service id in both organizations, with a task container.
  await testPool.query(
    `INSERT INTO swarm_services (workspace_id,cluster_id,service_id,name,image,mode,running_tasks,desired_tasks,row_key,row_hash,live_hash,first_seen_at)
    VALUES ($1,$2,'shared-service',$3,$3,'replicated',1,2,'shared-service',$3,$3,now())`,
    [workspaceId, cluster, marker],
  );
  await testPool.query(
    `INSERT INTO host_containers (host_id,container_id,name,state,swarm_service_id,row_key,row_hash,detail_hash,live_hash,first_seen_at)
    VALUES ($1,$2,$2,'running','shared-service',$2,$2,$2,$2,now())`,
    [host, marker + "-task"],
  );

  const channel = await one(
    `INSERT INTO notification_channels (workspace_id,name,type)
    VALUES ($1,$2,'webhook') RETURNING id`,
    workspaceId,
    marker,
  );
  const rule = await one(
    `INSERT INTO alert_rules (workspace_id,name,condition)
    VALUES ($1,$2,'{"property":"reboot_required","operator":"is_true"}') RETURNING id`,
    workspaceId,
    marker,
  );

  await testPool.query(
    `INSERT INTO alert_instances (workspace_id,rule_id,rule_name,host_id,property,condition,state,title,fired_at,updated_at)
     SELECT workspace_id,id,name,$2,'reboot_required',condition,'firing',name,now(),now()
     FROM alert_rules WHERE id=$1`,
    [rule, host],
  );
  await testPool.query(
    `WITH note AS (INSERT INTO notifications (workspace_id,kind) VALUES ($1,'test') RETURNING id)
     INSERT INTO notification_deliveries (workspace_id,notification_id,channel_id,channel_name,channel_type)
     SELECT $1,note.id,c.id,c.name,c.type FROM note,notification_channels c WHERE c.id=$2`,
    [workspaceId, channel],
  );
  const schedule = await one(
    `INSERT INTO report_schedules (workspace_id,name,cadence,weekday,hour,timezone)
    VALUES ($1,$2,'weekly',1,9,'UTC') RETURNING id`,
    workspaceId,
    marker,
  );
  const report = await one(
    `INSERT INTO reports (workspace_id,schedule_id,period_start,period_end,ranking_version,snapshot,trigger)
    VALUES ($1,$2,now()-interval '7 days',now(),1,$3,'scheduled') RETURNING id`,
    workspaceId,
    schedule,
    { ...reportExample, schedule: { ...reportExample.schedule, id: schedule, name: marker } },
  );

  await testPool.query(
    `INSERT INTO oauth_clients (client_id,user_id,name,redirect_uris) VALUES ($1,$2,$1,'[]')`,
    [marker, member.id],
  );
  const consent = await one(
    `INSERT INTO oauth_consents (client_id,user_id,reference_id,scopes) VALUES ($1,$2,$3,'["read"]') RETURNING id`,
    marker,
    member.id,
    workspaceId,
  );
  const token = await one(
    `INSERT INTO api_tokens (user_id,name,key,workspace_id) VALUES ($1,$2,$2,$3) RETURNING id`,
    member.id,
    marker,
    workspaceId,
  );

  await testPool.query(
    `INSERT INTO mcp_calls (workspace_id,user_id,credential_kind,api_token_id,client_name,tool,duration_ms)
    VALUES ($1,$2,'api_token',$3,$4,'list_hosts',1)`,
    [workspaceId, member.id, token, marker],
  );

  return {
    slug,
    workspaceId,
    owner,
    cookie: await ownerCookie(owner),
    marker,
    ids: {
      invitation,
      host,
      duplicate,
      agent,
      remote,
      image,
      cluster,
      channel,
      rule,
      schedule,
      report,
      member: member.id,
      consent,
      token,
    },
  };
}

export type Organization = Awaited<ReturnType<typeof seed>>;

export type Bravo = Organization & { existingLogin: string };

export async function seedTwoOrganizations() {
  const alpha = await seed("alpha");
  const bravo = await seed("bravo");

  // An unassigned account is visible to all owners and belongs to neither organization.
  const existingLogin = (await createUser()).username;

  // Issue after both agents exist, so the progress lookup cannot match a later agent.
  for (const org of [alpha, bravo]) {
    await testPool.query(
      `INSERT INTO enrollment_tokens (workspace_id,token,expires_at)
      VALUES ($1,$2,now()+interval '1 hour')`,
      [org.workspaceId, org.marker],
    );
  }

  return { alpha, bravo: { ...bravo, existingLogin } };
}

export async function cleanupOrganizations() {
  await cleanup();
  await testPool.query("DELETE FROM container_images WHERE image_id=ANY($1)", [images]);
  await testPool.query("DELETE FROM software_versions WHERE version=ANY($1)", [markers]);
  await testPool.query("DELETE FROM users WHERE username=ANY($1)", [
    markers.map((m) => m + "_new"),
  ]);
}

// Capture all direct workspace data and the rows owned through hosts, agents and people.
// Use a single statement so the whole hash describes one database snapshot.
const byWorkspace = [
  "hosts",
  "agents",
  "workspace_members",
  "workspace_invitations",
  "enrollment_tokens",
  "host_identities",
  "swarm_clusters",
  "swarm_services",
  "alert_rules",
  "alert_rule_channels",
  "alert_instances",
  "alert_events",
  "notification_channels",
  "notification_deliveries",
  "notifications",
  "reports",
  "report_schedules",
  "report_schedule_channels",
  "mcp_calls",
];
const byHost = [
  "agent_hosts",
  "host_software",
  "host_images",
  "host_docker",
  "host_containers",
  "host_services",
  "host_users",
  "host_listeners",
  "host_fact_state",
  "host_inventory_state",
  "snapshots",
  "findings",
  "finding_periods",
];
const byUser = [
  "accounts",
  "sessions",
  "oauth_clients",
  "oauth_consents",
  "oauth_access_tokens",
  "oauth_refresh_tokens",
  "api_tokens",
];

export async function snapshotOf(org: Organization) {
  const tables: Record<string, string> = {
    workspaces: "id=$1",
    users: "id=ANY($2)",
    agent_refusals: "agent_id IN (SELECT id FROM agents WHERE workspace_id=$1)",
    agent_credentials: "agent_id IN (SELECT id FROM agents WHERE workspace_id=$1)",
    software_versions: "version=$3",
    container_images: "image_id=$4",
    notification_delivery_attempts:
      "delivery_id IN (SELECT id FROM notification_deliveries WHERE workspace_id=$1)",
    alert_digest_items: "event_id IN (SELECT id FROM alert_events WHERE workspace_id=$1)",
    listening_sockets:
      "snapshot_id IN (SELECT s.id FROM snapshots s JOIN hosts h ON h.id=s.host_id WHERE h.workspace_id=$1)",
    ...Object.fromEntries(byWorkspace.map((table) => [table, "workspace_id=$1"])),
    ...Object.fromEntries(
      byHost.map((table) => [table, "host_id IN (SELECT id FROM hosts WHERE workspace_id=$1)"]),
    ),
    ...Object.fromEntries(byUser.map((table) => [table, "user_id=ANY($2)"])),
  };
  const sql = Object.entries(tables)
    .map(
      ([table, where]) =>
        `SELECT '${table}' AS name, to_jsonb(t)::text AS data FROM ${table} t WHERE ${where}`,
    )
    .join(" UNION ALL ");
  const { rows } = await testPool.query(sql + " ORDER BY name,data", [
    org.workspaceId,
    [org.owner.id, org.ids.member],
    org.marker,
    org.ids.image,
  ]);

  return createHash("sha256").update(JSON.stringify(rows)).digest("hex");
}
