package store

import (
	"context"
	"time"

	"github.com/jackc/pgx/v5"
)

// DeleteUnverifiedSignups removes abandoned open sign-ups in short
// transactions. Invitation sign-ups and legacy users have no open_signup_at.
func (s *Store) DeleteUnverifiedSignups(ctx context.Context, olderThan time.Duration) (int64, error) {
	cutoff := time.Now().Add(-olderThan)

	var total int64

	for {
		removed, err := s.deleteUnverifiedBatch(ctx, cutoff)

		total += removed
		if err != nil || removed == 0 {
			return total, err
		}
	}
}

func (s *Store) deleteUnverifiedBatch(ctx context.Context, cutoff time.Time) (int64, error) {
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return 0, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	rows, err := tx.Query(ctx, `
		SELECT id::text FROM users
		WHERE open_signup_at < $1 AND NOT email_verified
		  AND NOT EXISTS (SELECT 1 FROM workspace_members WHERE user_id=users.id)
		ORDER BY id LIMIT 100 FOR UPDATE SKIP LOCKED`, cutoff)
	if err != nil {
		return 0, err
	}

	ids, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil || len(ids) == 0 {
		return 0, err
	}
	// Read again after locking the account rows. Verifying the email and
	// accepting an invitation both change or lock those same rows.
	result, err := tx.Exec(ctx, `
		WITH deleted AS (
		     DELETE FROM users WHERE id=ANY($1::uuid[])
		       AND open_signup_at < $2 AND NOT email_verified
		       AND NOT EXISTS (SELECT 1 FROM workspace_members WHERE user_id=users.id)
		     RETURNING id
		), removed_tokens AS (
		     DELETE FROM verifications WHERE identifier LIKE 'reset-password:%'
		       AND value IN (SELECT id::text FROM deleted)
		)
		SELECT id FROM deleted`, ids, cutoff)
	if err != nil {
		return 0, err
	}

	if err := tx.Commit(ctx); err != nil {
		return 0, err
	}

	return result.RowsAffected(), nil
}
