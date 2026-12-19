# Development

```sh
git clone https://github.com/pippinmole/limpet.sh
cd limpet.sh
docker compose -f docker-compose.dev.yml up --build
```

Compose starts Postgres, runs migrations and serves the [API](http://localhost:8080)
and [dashboard](http://localhost:3000). The bundled credentials are for local development only.
To run `bun dev` outside
Docker, copy `apps/web/.env.example` to `apps/web/.env.local`.

To build the production stack from source instead of pulling images, use the
root [`docker-compose.yml`](../docker-compose.yml) with [`.env.example`](../.env.example).

## Repository layout

```text
agent/     Go host agent (collectors, enrollment, check-mounts)
install/   Install scripts for the platform and the host agent
server/    Go API, worker and migrations
apps/web/  Next.js dashboard (App Router, Bun, Better Auth, shadcn/ui)
apps/docs/ Documentation site (Next.js, Fumadocs, MDX pages)
packages/  shared JS packages (Bun workspaces + Turborepo)
deploy/    Compose + env for running the published images
docs/      Architecture, protocol, decision log, task tracker
```

## Further reading

- [Architecture and data flow](ARCHITECTURE.md)
- [Agent and server protocol](PROTOCOL.md)
- [Domain model](DOMAIN_MODEL.md)
- [Design decisions](decisions/README.md)
- [Why the dashboard reads Postgres directly](decisions/direct-postgres-reads.md)
- [Writing documentation](../apps/docs/README.md)
- [Releasing](RELEASING.md)
- [Release signing, version pins and rollback](RELEASE-REFERENCE.md)
