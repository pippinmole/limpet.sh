BEGIN;
INSERT INTO workspaces (id, name) VALUES ('00000000-0000-4000-8000-000000000001', 'Metrics demo')
ON CONFLICT DO NOTHING;
INSERT INTO hosts (workspace_id, hostname, archived_at, last_seen_at)
SELECT w.id, h.name, CASE WHEN h.name = 'retired' THEN now() END, now()
FROM workspaces w CROSS JOIN (VALUES ('web-01'), ('db-01'), ('clean'), ('retired')) h(name)
WHERE NOT EXISTS (SELECT FROM hosts WHERE workspace_id = w.id AND hostname = h.name);

INSERT INTO findings (host_id, kind, dedup_key, severity, status, image_id, image_os, image_arch, image_variant)
SELECT h.id, f.kind, f.key, f.severity, f.status,
  CASE WHEN f.kind = 'vulnerable_image' THEN 'demo' END,
  CASE WHEN f.kind = 'vulnerable_image' THEN 'linux' END,
  CASE WHEN f.kind = 'vulnerable_image' THEN 'arm64' END,
  CASE WHEN f.kind = 'vulnerable_image' THEN '' END
FROM hosts h
JOIN (VALUES
  ('web-01', 'vulnerable_package', 'a', 'critical', 'open'),
  ('web-01', 'vulnerable_package', 'b', 'high', 'open'),
  ('web-01', 'vulnerable_package', 'c', 'high', 'open'),
  ('web-01', 'vulnerable_image', 'd', 'critical', 'open'),
  ('db-01', 'vulnerable_package', 'e', 'medium', 'open'),
  ('clean', 'vulnerable_package', 'f', 'critical', 'resolved'),
  ('retired', 'vulnerable_package', 'g', 'high', 'open')
) f(hostname, kind, key, severity, status) ON h.hostname = f.hostname
ON CONFLICT DO NOTHING;
COMMIT;

-- Synthetic CVEs and lifecycles for the local dashboard only.
BEGIN;
INSERT INTO hosts (workspace_id, hostname, last_seen_at)
SELECT '00000000-0000-4000-8000-000000000001', name, now() - n * interval '5 minutes'
FROM unnest(ARRAY['api-01','api-02','worker-01','cache-01','edge-01','web-02'])
  WITH ORDINALITY AS s(name,n)
WHERE NOT EXISTS (SELECT FROM hosts WHERE hostname = name AND workspace_id = '00000000-0000-4000-8000-000000000001');

CREATE OR REPLACE VIEW demo_hosts AS
SELECT id AS host_id, hostname, last_seen_at
FROM hosts WHERE workspace_id = '00000000-0000-4000-8000-000000000001' AND archived_at IS NULL;

UPDATE findings f SET vuln_key = 'CVE-2099-900' || ascii(dedup_key),
  source_package = 'openssl', installed_version = '3.0.0', fixed_version = '3.0.2',
  fix_channel = 'standard', first_seen_at = now() - interval '18 days',
  resolved_at = CASE WHEN status = 'resolved' THEN now() - interval '5 days' END,
  cvss_v3_score = 8.1, epss_score = 0.18
FROM demo_hosts h WHERE f.host_id = h.host_id AND f.kind = 'vulnerable_package'
  AND f.vuln_key IS NULL AND dedup_key IN ('a','b','c','e','f');

WITH samples AS (
  SELECT h.host_id, n, (n * 17 + length(hostname)) % 31 AS age,
    (n * 7 + ascii(hostname) + ascii(right(hostname,1))) % 5 = 0 OR n % 7 = 0 AS patched,
    (ARRAY['openssl','linux','curl','libxml2','nginx','systemd','zlib','python3','openssh','git','libwebp','sqlite3'])[1+n%12] AS pkg,
    CASE WHEN n%13=0 THEN 'critical' WHEN n%4=0 THEN 'high'
         WHEN n%3=0 THEN 'medium' WHEN n%11=0 THEN 'unknown'
         WHEN n%5=0 THEN 'negligible' ELSE 'low' END AS bucket
  FROM demo_hosts h CROSS JOIN generate_series(1,95) n
  WHERE hostname <> 'clean' AND (n * 43 + ascii(hostname) + ascii(right(hostname,1))*7) % 101
    < CASE hostname WHEN 'edge-01' THEN 83 WHEN 'web-01' THEN 65 WHEN 'db-01' THEN 24 ELSE 42 END
), data AS (
  SELECT *, now() - (age+1)*interval '1 day' - n*interval '7 hours' AS opened,
    CASE WHEN patched THEN now() - age*interval '1 day' - n*interval '4 minutes' END AS closed
  FROM samples
)
INSERT INTO findings (host_id,kind,dedup_key,vuln_key,source_package,installed_version,fixed_version,
  fix_channel,severity,status,first_seen_at,resolved_at,is_kev,epss_score,cvss_v3_score)
SELECT host_id,'vulnerable_package','demo-'||n,'CVE-2099-'||(1000+n),pkg,'1.'||n||'.0',
  CASE WHEN n%3<>0 THEN '1.'||n||'.2' END, CASE WHEN n%3<>0 THEN 'standard' END,
  bucket,CASE WHEN patched THEN 'resolved' ELSE 'open' END,opened,closed,n%13=0,
  CASE bucket WHEN 'critical' THEN 0.81 WHEN 'high' THEN 0.14 ELSE 0.0001 END + n*0.00008,
  CASE bucket WHEN 'critical' THEN 9.8 WHEN 'high' THEN 8.3 WHEN 'medium' THEN 6.5 ELSE 3.4 END
FROM data ON CONFLICT DO NOTHING;

INSERT INTO finding_periods (finding_id,host_id,kind,severity,opened_at,closed_at,detected,resolved)
SELECT f.id,f.host_id,f.kind,f.severity,f.first_seen_at,f.resolved_at,true,f.status='resolved'
FROM findings f JOIN demo_hosts h USING(host_id)
WHERE f.kind='vulnerable_package' AND NOT EXISTS (SELECT FROM finding_periods p WHERE p.finding_id=f.id);

CREATE OR REPLACE VIEW demo_findings AS
SELECT h.*, f.vuln_key, f.source_package, f.installed_version, f.fixed_version, f.severity,
  f.status, f.first_seen_at, f.resolved_at, f.is_kev, f.epss_score, f.cvss_v3_score
FROM demo_hosts h JOIN findings f USING(host_id) WHERE f.kind='vulnerable_package';
CREATE OR REPLACE VIEW demo_periods AS
SELECT h.host_id,p.severity,p.opened_at,p.closed_at,p.detected,p.resolved,
  f.fixed_version IS NOT NULL AS patchable
FROM demo_hosts h JOIN finding_periods p USING(host_id)
JOIN findings f ON f.id=p.finding_id AND f.host_id=h.host_id WHERE p.kind='vulnerable_package';

DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='dashboard_reader') THEN
    CREATE ROLE dashboard_reader LOGIN PASSWORD 'demo-reader';
  END IF;
END $$;
GRANT SELECT ON demo_hosts, demo_findings, demo_periods TO dashboard_reader;
COMMIT;
