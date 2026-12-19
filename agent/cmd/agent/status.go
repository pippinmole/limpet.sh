package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"strings"
	"time"

	"charm.land/lipgloss/v2"

	"github.com/pippinmole/limpet.sh/agent/internal/control"
	"github.com/pippinmole/limpet.sh/agent/internal/terminal"
)

func showStatus(socketPath string, plain, asJSON bool, stdout, stderr io.Writer) int {
	response, err := control.Call(socketPath, "status")
	switch response.State {
	case "unconfigured", "paused", "unenrolled", "awaiting first push", "reporting", "upload failed":
	default:
		response = control.Response{State: "daemon unavailable"}
	}

	if err != nil {
		response = control.Response{State: "daemon unavailable"}
	}

	if asJSON {
		// Project the status fields explicitly so config fields stay out of this output.
		result := struct {
			ServerURL       string `json:"server_url,omitempty"`
			State           string `json:"state"`
			Version         string `json:"version,omitempty"`
			IntervalSeconds int    `json:"interval_seconds,omitempty"`
			LastAttempt     string `json:"last_attempt,omitempty"`
			LastSuccess     string `json:"last_success,omitempty"`
			Error           string `json:"error,omitempty"`
		}{
			ServerURL:       response.ServerURL,
			State:           response.State,
			Version:         response.Version,
			IntervalSeconds: response.IntervalSeconds,
			LastAttempt:     response.LastAttempt,
			LastSuccess:     response.LastSuccess,
			Error:           response.Error,
		}
		if err := json.NewEncoder(stdout).Encode(result); err != nil {
			return 1
		}
	} else {
		ui := terminal.New(stdout, stderr, plain)
		renderStatus(ui, response, time.Now())
	}

	if response.State == "daemon unavailable" {
		return 1
	}

	return 0
}

func renderStatus(ui *terminal.Renderer, response control.Response, now time.Time) {
	muted := lipgloss.NewStyle()
	if !ui.Plain {
		muted = muted.Foreground(lipgloss.Color("245"))
	}

	row := func(label, value string) {
		if value != "" {
			ui.Line(ui.Out, "  "+muted.Render(fmt.Sprintf("%-14s", label))+" "+terminal.Clean(value))
		}
	}

	run := func(command, purpose string) {
		ui.Line(ui.Out, fmt.Sprintf("  Run %s to %s.", ui.Command(asRoot(command)), purpose))
	}

	var cadence string
	if response.IntervalSeconds > 0 {
		cadence = "every " + compactDuration(time.Duration(response.IntervalSeconds)*time.Second)
	}

	switch response.State {
	case "daemon unavailable":
		renderUnavailableStatus(ui, localServiceState())

		return
	case "unconfigured":
		statusHeadline(ui, "209", "Setup required", "")
	case "unenrolled":
		statusHeadline(ui, "209", "Host not enrolled", "")
	case "reporting":
		statusHeadline(ui, "42", "Reporting", cadence)
		row("Last accepted", reportTime(response.LastSuccess, now))
	case "paused":
		statusHeadline(ui, "209", "Reporting paused", "")
		row("Last accepted", reportTime(response.LastSuccess, now))
		row("Schedule", cadence)
	case "awaiting first push":
		statusHeadline(ui, "6", "Waiting for first report", cadence)
		row("Last attempt", reportTime(response.LastAttempt, now))
	case "upload failed":
		reason := response.Error
		if reason == "upload failed" {
			reason = ""
		}

		statusHeadline(ui, "203", "Upload failed", reason)
		row("Last attempt", reportTime(response.LastAttempt, now))
		row("Last accepted", reportTime(response.LastSuccess, now))
		row("Schedule", cadence)
	}

	row("API URL", response.ServerURL)
	row("Daemon version", response.Version)

	switch response.State {
	case "unconfigured":
		run("limpet up", "configure and enroll this host")
	case "unenrolled":
		run("limpet up", "enroll this host")
	case "paused":
		run("limpet up", "resume reporting")
	case "upload failed":
		run("limpet sync", "retry the upload")
	}
}

func asRoot(command string) string {
	if os.Geteuid() != 0 {
		return "sudo " + command
	}

	return command
}

func statusHeadline(ui *terminal.Renderer, color, title, detail string) {
	detail = terminal.Clean(detail)

	if !ui.Plain {
		title = lipgloss.NewStyle().Bold(true).Foreground(lipgloss.Color(color)).Render("● " + title)
		if detail != "" {
			detail = lipgloss.NewStyle().Foreground(lipgloss.Color("245")).Render(detail)
		}
	}

	if detail != "" {
		title += "  " + detail
	}

	ui.Line(ui.Out, title)
}

// Query systemd only after a control socket failure. A missing socket alone
// does not tell us whether the service stopped or is still starting.
func localServiceState() string {
	if _, err := os.Stat("/run/systemd/system"); err != nil {
		return ""
	}

	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()

	out, err := exec.CommandContext(ctx, "/usr/bin/systemctl", "show", "limpet-agent.service",
		"--property=LoadState,ActiveState").Output()
	if err != nil {
		return "unknown"
	}

	return serviceState(string(out))
}

func serviceState(properties string) string {
	var load, active string

	for line := range strings.SplitSeq(properties, "\n") {
		key, value, _ := strings.Cut(line, "=")
		switch key {
		case "LoadState":
			load = value
		case "ActiveState":
			active = value
		}
	}

	if load == "not-found" {
		return ""
	}

	if load == "masked" {
		return "masked"
	}

	if load != "loaded" || active == "" {
		return "unknown"
	}

	return active
}

func renderStoppedService(ui *terminal.Renderer, out io.Writer, state, retry string) bool {
	switch state {
	case "inactive":
		ui.Line(out, "  The Limpet service is stopped.")
	case "failed":
		ui.Line(out, "  The Limpet service failed.")
	default:
		return false
	}

	ui.Line(out, "  Start    "+ui.Command(asRoot("systemctl start limpet-agent")))
	ui.Line(out, "  Retry    "+ui.Command(retry))
	ui.Line(out, "  If the service won't start, check its logs")
	renderServiceLogs(ui, out)

	return true
}

func renderUnavailableStatus(ui *terminal.Renderer, state string) {
	statusHeadline(ui, "203", "Daemon unavailable", "")

	if renderStoppedService(ui, ui.Out, state, "limpet status") {
		return
	}

	ui.Line(ui.Out, "  Could not get status from the local agent.")

	if state != "" {
		renderServiceChecks(ui, ui.Out)

		return
	}

	ui.Line(ui.Out, "  Socket   "+ui.Command("ls -l "+control.SocketPath))
	ui.Line(ui.Out, "  For Docker, run these on the host")
	ui.Line(ui.Out, "    "+ui.Command("docker ps -a --filter volume=limpet-agent-data"))
	ui.Line(ui.Out, "    If stopped, run "+ui.Command("docker start CONTAINER_ID"))
	ui.Line(ui.Out, "    "+ui.Command("docker logs --tail 50 CONTAINER_ID"))
}

func renderServiceChecks(ui *terminal.Renderer, out io.Writer) {
	ui.Line(out, "  Service  "+ui.Command(asRoot("systemctl status limpet-agent --no-pager")))
	renderServiceLogs(ui, out)
}

func renderServiceLogs(ui *terminal.Renderer, out io.Writer) {
	ui.Line(out, "  Logs     "+ui.Command(asRoot("journalctl -u limpet-agent -n 50 --no-pager")))
}

func compactDuration(d time.Duration) string {
	s := d.String()
	if d > 0 && d%time.Minute == 0 {
		s = strings.TrimSuffix(s, "0s")
		if d%time.Hour == 0 {
			s = strings.TrimSuffix(s, "0m")
		}
	}

	return s
}

func reportTime(raw string, now time.Time) string {
	t, err := time.Parse(time.RFC3339, raw)
	if err != nil || t.After(now) {
		return raw
	}

	age := now.Sub(t).Truncate(time.Second)
	if age >= 24*time.Hour {
		return fmt.Sprintf("%dd ago  (%s)", age/(24*time.Hour), raw)
	}

	if age >= time.Minute {
		age = age.Truncate(time.Minute)
	}

	return compactDuration(age) + " ago  (" + raw + ")"
}

func daemonGuidance() string {
	if _, err := exec.LookPath("systemctl"); err != nil {
		return "Check the agent process and its logs. In Docker, run docker logs <container> on the host."
	}

	return "Check the service with systemctl status limpet-agent"
}
