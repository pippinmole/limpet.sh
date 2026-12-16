package store

import (
	"context"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/pippinmole/limpet.sh/server/internal/findings"
)

// Which findings syncFindingPeriods covers, as a condition on findings f.
const (
	periodsOfHost     = `f.host_id = $1::uuid`
	periodsOfFindings = `f.id = ANY($1::uuid[])`
)

// syncFindingPeriods brings finding_periods (migration 0028) in line with
// the findings in scope, as of now: it closes the open period of a finding
// that resolved or changed severity, then opens one for every open finding
// without one. It must run in the transaction that changed the findings, so
// the history never disagrees with them. Unchanged findings write nothing.
func syncFindingPeriods(ctx context.Context, tx pgx.Tx, scope string, arg any, now time.Time) error {
	// GREATEST keeps the range valid if the clock stepped back since the
	// period opened.
	if _, err := tx.Exec(ctx, `
		UPDATE finding_periods p
		SET closed_at = GREATEST($2::timestamptz, p.opened_at + interval '1 microsecond'),
		    resolved = f.status <> 'open'
		FROM findings f
		WHERE f.id = p.finding_id AND p.closed_at IS NULL AND `+scope+`
		  AND (f.status <> 'open' OR p.severity <> COALESCE(f.severity, 'unknown'))
	`, arg, now); err != nil {
		return fmt.Errorf("close finding periods: %w", err)
	}
	// A period following one that did not resolve continues it at another
	// severity: it starts where that one ended and is not a new detection.
	if _, err := tx.Exec(ctx, `
		INSERT INTO finding_periods (finding_id, host_id, kind, severity, opened_at, detected)
		SELECT f.id, f.host_id, f.kind, COALESCE(f.severity, 'unknown'),
		       CASE WHEN last.resolved THEN GREATEST($2::timestamptz, last.closed_at)
		            ELSE COALESCE(last.closed_at, $2::timestamptz) END,
		       COALESCE(last.resolved, true)
		FROM findings f
		LEFT JOIN LATERAL (
			SELECT p.closed_at, p.resolved FROM finding_periods p
			WHERE p.finding_id = f.id
			ORDER BY p.opened_at DESC LIMIT 1
		) last ON true
		WHERE `+scope+` AND f.status = 'open' AND f.kind = ANY($3)
		  AND NOT EXISTS (SELECT 1 FROM finding_periods p WHERE p.finding_id = f.id AND p.closed_at IS NULL)
	`, arg, now, findings.VulnKinds); err != nil {
		return fmt.Errorf("open finding periods: %w", err)
	}

	return nil
}
