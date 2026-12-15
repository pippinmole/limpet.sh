package store

import (
	"context"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"

	"github.com/pippinmole/upkeep.sh/server/internal/notify"
	"github.com/pippinmole/upkeep.sh/server/internal/sealed"
)

// ConfigureChannelSecrets runs before the worker starts consuming jobs.
// Lock and re-read one channel at a time so startup cannot overwrite edits
// or race another worker rotating the same key.
func (s *Store) ConfigureChannelSecrets(ctx context.Context, keys *sealed.Sealer, specs []notify.Spec) error {
	return s.configureChannelSecrets(ctx, keys, specs, nil)
}

// configureChannelSecrets rotates every channel, or only one workspace's:
// tests share a database, and must not seal other tests' channels.
func (s *Store) configureChannelSecrets(ctx context.Context, keys *sealed.Sealer, specs []notify.Spec, workspaceID *string) error {
	s.channelKeys = keys

	s.sealedFields = make(map[string]map[string]bool)
	for _, spec := range specs {
		fields := make(map[string]bool)

		for _, field := range spec.Fields {
			if field.Sealed {
				fields[field.Key] = true
			}
		}

		s.sealedFields[spec.Type] = fields
	}

	if keys == nil {
		return nil
	}

	var after *string
	for {
		rows, err := s.Pool.Query(ctx, `SELECT id::text FROM notification_channels
 WHERE ($1::uuid IS NULL OR id > $1) AND ($2::uuid IS NULL OR workspace_id = $2)
 ORDER BY notification_channels.id LIMIT 256`, after, workspaceID)
		if err != nil {
			return err
		}

		ids, err := pgx.CollectRows(rows, pgx.RowTo[string])
		if err != nil {
			return err
		}

		if len(ids) == 0 {
			return nil
		}

		for _, id := range ids {
			if err := pgx.BeginFunc(ctx, s.Pool, func(tx pgx.Tx) error { return s.rotateChannel(ctx, tx, id) }); err != nil {
				return fmt.Errorf("rotate notification channel %s: %w", id, err)
			}
		}

		after = &ids[len(ids)-1]
	}
}

func (s *Store) rotateChannel(ctx context.Context, tx pgx.Tx, id string) error {
	var (
		config, secrets map[string]any
		kind, workspace string
	)

	err := tx.QueryRow(ctx, `SELECT workspace_id::text,type,config,secrets FROM notification_channels WHERE id=$1 FOR UPDATE`, id).Scan(&workspace, &kind, &config, &secrets)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}

	if err != nil {
		return err
	}

	changed := false

	for i, fields := range []map[string]any{config, secrets} {
		for key, val := range fields {
			if i == 0 && !s.sealedFields[kind][key] {
				continue
			}

			plain, ok := val.(string)
			if !ok {
				return errors.New("expected a string in a protected channel field")
			}

			encrypted, err := s.channelKeys.Rotate(plain, workspace)
			if err != nil {
				return err
			}

			if encrypted != plain {
				changed = true
				fields[key] = encrypted
			}
		}
	}

	if !changed {
		return nil
	}

	_, err = tx.Exec(ctx, "UPDATE notification_channels SET config=$2,secrets=$3 WHERE id=$1", id, config, secrets)

	return err
}
