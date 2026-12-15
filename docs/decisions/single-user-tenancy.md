# Single-user tenancy for MVP (no orgs/teams)

**Superseded.** Migration 0023 moved data from direct user ownership to one shared workspace per install.
Migrations 0029–0032 introduced separate organizations, roles on memberships, organization addresses and
organization-scoped MCP credentials. See [MEMBERS.md](../MEMBERS.md) for the current model. This record
describes the original release.

`hosts.user_id` is a direct FK, not `hosts.org_id`. Simplest schema for
launch; adding an organization layer later is a straightforward
migration (`users` → `organizations` → `hosts`) if team customers show
up, and not worth the upfront complexity for a solo founder before
there's demand.
