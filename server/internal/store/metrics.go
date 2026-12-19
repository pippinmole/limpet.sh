package store

import (
	"context"

	"github.com/jackc/pgx/v5"
)

// HostFindingCounts has one row per host and patch status, including zero counts.
type HostFindingCounts struct {
	ID, Hostname                                     string
	Patchable                                        bool
	Critical, High, Medium, Low, Negligible, Unknown int64
}

func (s *Store) HostPackageCounts(ctx context.Context, workspace string) ([]HostFindingCounts, error) {
	rows, err := s.Pool.Query(ctx, `
 SELECT h.id::text, h.hostname, bucket.patchable,
   count(*) FILTER (WHERE f.severity = 'critical'),
   count(*) FILTER (WHERE f.severity = 'high'),
   count(*) FILTER (WHERE f.severity = 'medium'),
   count(*) FILTER (WHERE f.severity = 'low'),
   count(*) FILTER (WHERE f.severity = 'negligible'),
   count(f.id) FILTER (WHERE coalesce(f.severity, '') NOT IN ('critical','high','medium','low','negligible'))
 FROM hosts h
 CROSS JOIN (VALUES (true), (false)) AS bucket(patchable)
 LEFT JOIN findings f ON f.host_id = h.id AND f.status = 'open' AND f.kind = 'vulnerable_package'
   AND (f.fixed_version IS NOT NULL) = bucket.patchable
 WHERE h.workspace_id = $1 AND h.archived_at IS NULL
 GROUP BY h.id, bucket.patchable ORDER BY h.id, bucket.patchable`, workspace)
	if err != nil {
		return nil, err
	}

	return pgx.CollectRows(rows, pgx.RowToStructByPos[HostFindingCounts])
}
