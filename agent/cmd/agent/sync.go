package main

import (
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/pippinmole/limpet.sh/agent/internal/collector"
)

func syncAllowed(paused, enrolled bool, retryUntil, now time.Time) error {
	switch {
	case paused:
		return errors.New("agent is paused. Resume with sudo limpet up")
	case !enrolled:
		return errors.New("agent is unenrolled. Enroll with sudo limpet up --token-file PATH")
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
