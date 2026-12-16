# Operating limpet.sh

## Suspending an organization

Run these statements in Postgres. Replace the sample slug and check the returned ID.
Members keep access to their other organizations. Agents and MCP requests for the suspended organization are refused.

```sql
UPDATE workspaces SET suspended_at = now() WHERE slug = 'acme' RETURNING id;
```

To restore access, run

```sql
UPDATE workspaces SET suspended_at = NULL WHERE slug = 'acme' RETURNING id;
```

## Disabling an account

Choose the account by its user ID. This example locks its memberships and refuses to disable
the last enabled owner in any organization. Check that the statement returns the expected account.
If the user is the only enabled owner, appoint another owner before disabling them.

```sql
BEGIN;
SELECT id FROM users WHERE id = '00000000-0000-0000-0000-000000000001' FOR UPDATE;
SELECT id FROM workspaces WHERE id IN (
  SELECT workspace_id FROM workspace_members WHERE user_id = '00000000-0000-0000-0000-000000000001'
) ORDER BY id FOR NO KEY UPDATE;
WITH disabled AS (
  UPDATE users u SET disabled_at = now()
  WHERE u.id = '00000000-0000-0000-0000-000000000001'
    AND NOT EXISTS (
      SELECT FROM workspace_members m WHERE m.user_id = u.id AND m.role = 'owner'
        AND NOT EXISTS (
          SELECT FROM workspace_members other JOIN users v ON other.user_id = v.id
          WHERE other.workspace_id = m.workspace_id AND other.role = 'owner'
            AND other.user_id <> u.id AND v.disabled_at IS NULL
        )
    )
  RETURNING id
), revoked AS (
  DELETE FROM sessions WHERE user_id IN (SELECT id FROM disabled)
)
SELECT id FROM disabled;
COMMIT;
```

To allow sign-in again, run

```sql
UPDATE users SET disabled_at = NULL WHERE id = '00000000-0000-0000-0000-000000000001' RETURNING id;
```

## Before opening public sign-up

- Publish the terms of service and privacy policy.
- Publish an abuse contact and make sure someone monitors it.
- Take backups and test restoring them.
- Configure an SMTP provider and verify the sending domain. Test verification, invitation and recovery email delivery.
- Review hosted configuration and complete the hosted and self-hosted tenancy checks before enabling `LIMPET_HOSTED`.
