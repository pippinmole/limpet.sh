package main

import (
	"bytes"
	"errors"
	"os"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/pippinmole/limpet.sh/agent/internal/collector"
	"github.com/pippinmole/limpet.sh/agent/internal/terminal"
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
		{name: "unenrolled", want: "limpet up"},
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

func TestSyncUnavailable(t *testing.T) {
	for _, tc := range []struct {
		err  error
		want string
	}{
		{os.ErrNotExist, "socket is missing"},
		{os.ErrPermission, "was denied"},
		{syscall.ECONNREFUSED, "refused the connection"},
		{os.ErrDeadlineExceeded, "limpet status"},
		{errors.New("private detail"), "Could not confirm"},
	} {
		var stdout, stderr bytes.Buffer
		renderSyncUnavailable(terminal.New(&stdout, &stderr, true), nil, tc.err, "")

		got := stderr.String()
		for _, want := range []string{"Daemon unavailable", tc.want, "sudo limpet sync", "on a schedule", "systemd install command", "Install a limpet"} {
			if !strings.Contains(got, want) {
				t.Errorf("missing %q in %q", want, got)
			}
		}

		if strings.Contains(got, "docker ") || strings.Contains(got, "ls -l") || strings.Contains(got, "systemctl") {
			t.Errorf("unexpected diagnostics: %q", got)
		}

		if stdout.Len() != 0 || strings.Contains(got, "private detail") || strings.Contains(got, "\x1b") {
			t.Errorf("unexpected sync output: stdout=%q stderr=%q", stdout.String(), got)
		}
	}
}

func TestSyncSystemdRecovery(t *testing.T) {
	for _, canStart := range []bool{true, false} {
		var stderr bytes.Buffer
		renderSyncRecovery(terminal.New(nil, &stderr, true), true, canStart)

		got := stderr.String()
		for _, command := range []string{"systemctl status limpet-agent", "journalctl -u limpet-agent"} {
			if !strings.Contains(got, command) {
				t.Errorf("missing %q in %q", command, got)
			}
		}

		if strings.Contains(got, "docker") || strings.Contains(got, "systemctl start limpet-agent") != canStart ||
			strings.Contains(got, "limpet sync") != canStart {
			t.Errorf("incorrect systemd recovery (canStart=%t): %q", canStart, got)
		}
	}
}
