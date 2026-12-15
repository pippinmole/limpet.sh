# Auth: self-hosted Better Auth, not a managed vendor (Clerk/Auth0)

Fits the project's self-hosted, no-vendor-sprawl pitch — a security
monitoring tool that itself depends on a third-party auth vendor is a
harder sell. Cost: we own session/password security rather than
offloading it.

Better Auth runs inside the Next.js app and uses our Postgres database.
It stores bcrypt passwords at cost 12 and database sessions with a signed cookie
(`BETTER_AUTH_SECRET`). Those sessions can be revoked. Its `user` model is mapped onto our existing
`users` table so every `users(id)` foreign key is untouched
(migrations/0018_better_auth).

Replaced Auth.js (next-auth v5, still beta, Credentials provider, JWT
sessions): the credentials path there is deliberately second-class, and
Better Auth gives sessions, usernames and future methods (2FA, passkeys,
OAuth) as plugins without leaving our database.

## Hosted and self-hosted modes

Both modes use the same Better Auth instance. Self-hosted users can sign in by username
or email, and SMTP is optional. Hosted mode uses email sign-in and requires verification.
Configured account SMTP also enables invitations and password recovery. Organization roles
live on memberships, separate from the account. The organization plugin maps its models
to our tables, and the app exposes its own membership and invitation actions.
