package reports

import (
	"slices"
	"testing"

	"github.com/pippinmole/limpet.sh/server/internal/severity"
)

func TestFleetSummary(t *testing.T) {
	in := Inputs{Findings: []InputFinding{
		{Severity: severity.BucketHigh, VulnKey: "CVE-2024-1234"},
		{Severity: severity.BucketHigh, VulnKey: "CVE-2024-5678"},
		{Severity: severity.BucketHigh, VulnKey: "other-advisory"},
		{Severity: severity.BucketMedium, VulnKey: "CVE-2024-9999"},
		{Severity: severity.BucketCritical, VulnKey: "CVE-2024-1234"},
	}}

	f := buildFleet(in)
	if f.Severity["high"] != 3 || f.Severity["critical"] != 1 || len(f.Severity) != 6 ||
		!slices.Equal(f.HighCVEs, []string{"CVE-2024-5678"}) || !slices.Equal(f.CriticalCVEs, []string{"CVE-2024-1234"}) {
		t.Errorf("unexpected fleet: %+v", f)
	}

	prev := Snapshot{Fleet: f}
	if Compare(&prev, "previous", Snapshot{}).PreviousSeverity["high"] != 3 {
		t.Error("previous severity missing")
	}

	if len(Compare(&Snapshot{}, "legacy", Snapshot{}).PreviousSeverity) != 0 {
		t.Error("unexpected baseline for old report")
	}
}
