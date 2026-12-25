# Host vulnerability metrics demo

Run these commands from this directory with Docker Compose.

```sh
docker compose build api
docker compose up -d --no-build
```

Open [Grafana](http://127.0.0.1:13000/d/limpet-hosts/host-vulnerabilities)
after the first 10-second scrape. Check [Prometheus targets](http://127.0.0.1:19090/targets)
or inspect the endpoint directly.

```sh
curl -fsS -H 'Authorization: Bearer demo-only' http://127.0.0.1:19080/metrics
```

This isolated stack uses synthetic findings and the regular server image.
It skips the worker and feed downloads. Ports bind to loopback. Anonymous
Grafana access and fixed credentials are for local use only.

Use **Servers** at the top to select one, several, or all nine demo hosts.
Use **Patch status** to show all findings, patchable findings (a fixed
version is recorded, including subscription-only fixes), or non-patchable
findings (no fixed version recorded). The selected server count stays
constant. The history panels group periods by the latest recorded patch
status of each finding because the database does not track when fixes
became available. Resolved findings retain their last recorded status.

The default 30-day window controls the daily trends and resolved CVEs.
The other panels show current exposure. The tables support column filters.
All CVE-2099 identifiers, versions and scores are fictional.

On a fresh seed expect 108 Prometheus series and 225 open findings
(155 patchable and 70 non-patchable),
including 41 on web-01, 51 on edge-01 and zero on clean. The other
workspace, archived hosts and image findings are excluded.

Prometheus supplies the open and critical counts. Grafana also connects
to the demo database as dashboard_reader for the server list, detailed
breakdowns, finding history and CVE tables. The role receives SELECT on
three workspace-specific views. These panels require those views and the
provisioned data sources. Keep this anonymous demo isolated from real data.

Stop the demo and remove its data with `docker compose down -v`.

## API and queries

The Go API registers `GET /metrics` when both `LIMPET_METRICS_WORKSPACE_ID`
and `LIMPET_METRICS_TOKEN` are set. Configure the UUID of the workspace to
export and a separate, randomly generated bearer token. Supplying only one
setting fails startup. Keep the route private, use TLS across networks, and
restrict access to the monitoring data since it includes hostnames.

Each scrape runs one aggregate query against the existing findings table,
with a five-second deadline. Query errors return HTTP 503. The gauge counts
open host package findings, so one vulnerability affecting several source
packages can count several times. Zero means no recorded open findings and
does not establish that the scan succeeded or is current.

For totals per host, use one scrape target per workspace to avoid counting
replicas twice. Host IDs distinguish machines that share a hostname.

```promql
sum by (host_id, hostname) (limpet_host_open_package_findings{job="limpet"})
```

For hosts with urgent findings, use

```promql
sum by (host_id, hostname) (limpet_host_open_package_findings{job="limpet",severity=~"critical|high"}) > 0
```

For production, start with a one-minute scrape interval and measure database
load at fleet size. Six severity buckets and two values of the `patchable` label
mean 12,000 active series per 1,000
hosts. Renames create new series. Avoid package and CVE labels. Monitor
`up{job="limpet"}` and add scan freshness before relying on zero counts.
