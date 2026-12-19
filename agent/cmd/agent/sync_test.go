package main

import (
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/pippinmole/limpet.sh/agent/internal/collector"
)

func TestSyncAllowed(t *testing.T) {
	now := time.Date(2026, time.December, 18, 12, 0, 0, 0, time.UTC)
	for _, tc := range []struct {
		name       string
		paused     bool
		enrolled   bool
		retryUntil time.Time
		want       string
	}{
		{name: "paused", paused: true, enrolled: true, want: "sudo limpet up"},
		{name: "unenrolled", want: "sudo limpet up --token-file PATH"},
		{name: "retry delay active", enrolled: true, retryUntil: now.Add(time.Second), want: "2026-12-18T12:00:01Z"},
		{name: "retry deadline reached", enrolled: true, retryUntil: now},
		{name: "retry deadline passed", enrolled: true, retryUntil: now.Add(-time.Second)},
		{name: "no retry scheduled", enrolled: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			err := syncAllowed(tc.paused, tc.enrolled, tc.retryUntil, now)
			if tc.want == "" {
				if err != nil {
					t.Fatalf("syncAllowed() = %v, want nil", err)
				}

				return
			}

			if err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("syncAllowed() = %v, want guidance containing %q", err, tc.want)
			}
		})
	}
}

func TestSyncSummary(t *testing.T) {
	snap := collector.Snapshot{
		Host:             collector.Host{Hostname: "private-host"},
		Packages:         []collector.Package{{Name: "private-package"}},
		ListeningSockets: []collector.Socket{{LocalAddr: "192.0.2.10"}},
		RebootRequired:   true,
		Docker: &collector.Docker{
			Containers: make([]collector.DockerContainer, 3),
			Images:     make([]collector.DockerImage, 2),
		},
		Collectors: map[string]collector.CollectorStatus{
			"private-name":            collector.Failed(errors.New("cannot read /private/path")),
			collector.CollectorArch:   collector.Failed(errors.New("host error")),
			collector.CollectorOS:     collector.OK(),
			collector.CollectorKernel: collector.Skipped("private reason"),
		},
	}

	want := "Collected 1 package, 1 listening socket, 0 services, 0 users, 3 containers, 2 images. Reboot required. 2 collectors failed"
	if got := syncSummary(snap); got != want {
		t.Fatalf("syncSummary() = %q, want %q", got, want)
	}
}
