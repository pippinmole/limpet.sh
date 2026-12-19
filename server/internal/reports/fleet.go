package reports

import (
	"regexp"
	"slices"
	"strings"

	"github.com/pippinmole/limpet.sh/server/internal/severity"
)

// FleetSummary counts every open finding, but lists each CVE only once,
// at its highest severity across the estate.
type FleetSummary struct {
	Severity     map[string]int `json:"severity"`
	Firing       []FiringRule   `json:"firing"`
	CriticalCVEs []string       `json:"critical_cves"`
	HighCVEs     []string       `json:"high_cves"`
}

type FiringRule struct {
	Name      string `json:"name"`
	Instances int    `json:"instances"`
	Hosts     int    `json:"hosts"`
}

var cveID = regexp.MustCompile(`^CVE-\d{4}-\d{4,}$`)

func buildFleet(in Inputs) *FleetSummary {
	fleet := &FleetSummary{
		Severity:     map[string]int{},
		Firing:       append([]FiringRule{}, in.Firing...),
		CriticalCVEs: []string{}, HighCVEs: []string{},
	}
	for b := severity.BucketNegligible; b <= severity.BucketCritical; b++ {
		fleet.Severity[b.String()] = 0
	}

	worst := map[string]severity.Bucket{}

	for _, f := range in.Findings {
		fleet.Severity[f.Severity.String()]++
		if f.Severity >= severity.BucketHigh {
			id := strings.ToUpper(f.VulnKey)
			if cveID.MatchString(id) {
				worst[id] = max(worst[id], f.Severity)
			}
		}
	}

	for id, bucket := range worst {
		if bucket == severity.BucketCritical {
			fleet.CriticalCVEs = append(fleet.CriticalCVEs, id)
		} else {
			fleet.HighCVEs = append(fleet.HighCVEs, id)
		}
	}

	slices.Sort(fleet.CriticalCVEs)
	slices.Sort(fleet.HighCVEs)

	return fleet
}
