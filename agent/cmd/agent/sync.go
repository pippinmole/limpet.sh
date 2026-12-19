package main

import (
	"errors"
	"fmt"
	"os"
	"strings"
	"syscall"
	"time"

	"github.com/pippinmole/limpet.sh/agent/internal/collector"
	"github.com/pippinmole/limpet.sh/agent/internal/terminal"
)

func syncAllowed(paused, enrolled bool, retryUntil, now time.Time) error {
	switch {
	case paused:
		return errors.New("agent is paused. Resume with sudo limpet up")
	case !enrolled:
		return errors.New("agent is unenrolled. Enroll with limpet up")
	case now.Before(retryUntil):
		return fmt.Errorf("server requested a retry delay. Run sudo limpet sync after %s", retryUntil.UTC().Format(time.RFC3339Nano))
	default:
		return nil
	}
}

func syncSummary(snap collector.Snapshot) string {
	count := func(n int, item string) string {
		if n != 1 {
			item += "s"
		}

		return fmt.Sprintf("%d %s", n, item)
	}

	var summary strings.Builder
	fmt.Fprintf(&summary, "Collected %s, %s, %s, %s",
		count(len(snap.Packages), "package"), count(len(snap.ListeningSockets), "listening socket"),
		count(len(snap.Services), "service"), count(len(snap.Users), "user"))

	if snap.Docker != nil {
		fmt.Fprintf(&summary, ", %s, %s", count(len(snap.Docker.Containers), "container"), count(len(snap.Docker.Images), "image"))
	}

	if snap.RebootRequired {
		summary.WriteString(". Reboot required")
	}

	failed := 0

	for _, status := range snap.Collectors {
		if status.Status == collector.StatusError {
			failed++
		}
	}

	if failed != 0 {
		fmt.Fprintf(&summary, ". %s failed", count(failed, "collector"))
	}

	return summary.String()
}

func renderSyncUnavailable(ui *terminal.Renderer, progress *terminal.Progress, err error, state string) {
	if progress != nil {
		progress.Finish(false, "Daemon unavailable")
	} else {
		ui.Error("Daemon unavailable", "")
	}

	if renderStoppedService(ui, ui.Err, state, asRoot("limpet sync")) {
		return
	}

	reason := "Could not confirm the sync with the local agent."

	switch {
	case errors.Is(err, os.ErrNotExist):
		reason = "Sync could not start. The local agent socket is missing."
	case errors.Is(err, os.ErrPermission):
		reason = "Sync could not start. Access to the local agent socket was denied."
	case errors.Is(err, syscall.ECONNREFUSED):
		reason = "Sync could not start. The local agent refused the connection."
	case os.IsTimeout(err):
		reason = "The local agent timed out. Check the last upload with " + ui.Command("limpet status") + "."
	}

	ui.Line(ui.Err, "  "+reason)

	canStart := errors.Is(err, os.ErrNotExist) || errors.Is(err, syscall.ECONNREFUSED)
	renderSyncRecovery(ui, state != "", canStart && state == "unknown")
}

func renderSyncRecovery(ui *terminal.Renderer, systemd, canStart bool) {
	if systemd {
		if canStart {
			ui.Line(ui.Err, "  If stopped, run "+ui.Command(asRoot("systemctl start limpet-agent")))
			ui.Line(ui.Err, "  Then retry "+ui.Command(asRoot("limpet sync")))
		}

		renderServiceChecks(ui, ui.Err)

		return
	}

	ui.Line(ui.Err, "  Run "+ui.Command("sudo limpet sync")+" on the Linux host running the Limpet service.")
	ui.Line(ui.Err, "  Docker installs only report on a schedule. To enable manual sync,")
	ui.Line(ui.Err, "  use the systemd install command from Dashboard → Limpets → Install a limpet.")
}
