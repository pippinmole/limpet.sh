package store

// finding_periods (store/findingperiods.go) against a real database:
// skipped unless LIMPET_TEST_DATABASE_URL is set.

import (
	"context"
	"slices"
	"testing"
	"time"

	"github.com/pippinmole/limpet.sh/server/internal/findings"
	"github.com/pippinmole/limpet.sh/server/internal/inventory"
	"github.com/pippinmole/limpet.sh/server/internal/osv"
)

type periodRow struct {
	Severity                 string
	Open, Detected, Resolved bool
}

// periods returns a finding's history, oldest first, and fails the test when
// a period overlaps the one before it.
func (f *matchFixture) periods(key string) []periodRow {
	f.t.Helper()

	rows, err := f.s.Pool.Query(context.Background(), `
		SELECT p.severity, p.opened_at, p.closed_at, p.detected, p.resolved
		FROM finding_periods p JOIN findings f ON f.id = p.finding_id
		WHERE f.host_id = $1 AND f.dedup_key = $2 ORDER BY p.opened_at
	`, f.hostID, key)
	if err != nil {
		f.t.Fatal(err)
	}
	defer rows.Close()

	var (
		out  []periodRow
		last *time.Time
	)

	for rows.Next() {
		var (
			r      periodRow
			opened time.Time
			closed *time.Time
		)
		if err := rows.Scan(&r.Severity, &opened, &closed, &r.Detected, &r.Resolved); err != nil {
			f.t.Fatal(err)
		}

		if len(out) > 0 {
			if last == nil || opened.Before(*last) {
				f.t.Errorf("%s: period opened %v before the previous one closed (%v)", key, opened, last)
			} else if !r.Detected && !opened.Equal(*last) {
				f.t.Errorf("%s: continued period opened %v, previous closed %v", key, opened, *last)
			}
		}

		last, r.Open = closed, closed == nil
		out = append(out, r)
	}

	if err := rows.Err(); err != nil {
		f.t.Fatal(err)
	}

	return out
}

func (f *matchFixture) wantPeriods(step, key string, want ...periodRow) {
	f.t.Helper()

	if got := f.periods(key); !slices.Equal(got, want) {
		f.t.Errorf("%s: periods = %+v, want %+v", step, got, want)
	}
}

func TestFindingPeriods(t *testing.T) {
	f := newMatchFixture(t)
	ctx := context.Background()
	cve := f.cve()
	key := findings.DedupKey("swlib", cve)
	f.upsert(f.perCVE(cve, row("swlib", osv.ChannelStandard, sp("1.0-2"), "medium")))

	push := func(minute int, version string) {
		t.Helper()
		f.matchPush(f.pushK(minute, "", []inventory.Item{srcPkg("libsw1", version, "swlib", version)}...))
		f.reconcile()
	}

	push(1, "1.0-1")

	first := periodRow{Severity: "medium", Open: true, Detected: true}
	f.wantPeriods("opened", key, first)

	f.reconcile()
	f.wantPeriods("unchanged", key, first)

	// Re-ranked: continues at the new severity, neither new nor fixed.
	since := time.Now().Add(-time.Minute)

	if _, err := f.s.Pool.Exec(ctx, `
		INSERT INTO cves (id, is_kev, epss_score) VALUES ($1, true, 0.9)
		ON CONFLICT (id) DO UPDATE SET is_kev = true, epss_score = 0.9, updated_at = now()`, cve); err != nil {
		t.Fatal(err)
	}

	if rr, err := f.s.RerankFindings(ctx, since); err != nil || rr.Updated < 1 {
		t.Fatalf("rerank: %+v, %v", rr, err)
	}

	medium := periodRow{Severity: "medium", Detected: true}
	f.wantPeriods("re-ranked", key, medium, periodRow{Severity: "critical", Open: true})

	push(2, "1.0-2")

	critical := periodRow{Severity: "critical", Resolved: true}
	f.wantPeriods("fixed", key, medium, critical)

	// Back again: a new detection, not a continuation.
	push(3, "1.0-1")
	f.wantPeriods("reopened", key, medium, critical, periodRow{Severity: "critical", Open: true, Detected: true})

	// A clock that stepped back must not break the write.
	tx, err := f.s.Pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if _, err := tx.Exec(ctx, `UPDATE findings SET severity = 'low' WHERE host_id = $1 AND dedup_key = $2`, f.hostID, key); err != nil {
		t.Fatal(err)
	}

	if err := syncFindingPeriods(ctx, tx, periodsOfHost, f.hostID, time.Now().Add(-24*time.Hour)); err != nil {
		t.Errorf("sync with an earlier clock: %v", err)
	}
}
