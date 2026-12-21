package main

import (
	"encoding/json"
	"io"
	"os"
	"os/exec"
	"time"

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
		renderStatus(terminal.New(stdout, stderr, plain), response, time.Now())
	}

	if response.State == "daemon unavailable" {
		return 1
	}

	return 0
}

func renderStatus(ui *terminal.Renderer, response control.Response, now time.Time) {
	ui.Gap(ui.Out)
	defer ui.Gap(ui.Out)

	var lead, command string

	switch response.State {
	case "daemon unavailable":
		ui.State(terminal.Bad, "Can't reach the agent", "")
		ui.Next(daemonCheck())

		return
	case "reporting":
		ui.State(terminal.Good, "Reporting", "")
	case "paused":
		ui.State(terminal.Waiting, "Paused", "")

		lead, command = "Resume reporting:", asRoot("limpet up")
	case "unconfigured":
		ui.State(terminal.Waiting, "Not configured", "")

		lead, command = "Configure and enroll this host:", asRoot("limpet up")
	case "unenrolled":
		ui.State(terminal.Waiting, "Not enrolled", "")

		lead, command = "Enroll this host:", asRoot("limpet up")
	case "awaiting first push":
		ui.State(terminal.Waiting, "Waiting for the first report", "")
	case "upload failed":
		reason := response.Error
		if reason == response.State {
			reason = "" // no more is known
		}

		ui.State(terminal.Bad, "Upload failed", reason)

		lead, command = "Retry now:", asRoot("limpet sync")
	}

	ui.Gap(ui.Out)

	var rows []terminal.Row

	if response.State != "unconfigured" && response.State != "unenrolled" {
		// After an accepted report both times are the same.
		if response.State == "upload failed" || response.LastSuccess == "" {
			rows = append(rows, ui.Time("Last attempt", response.LastAttempt, now))
		}

		rows = append(rows, ui.Time("Last accepted", response.LastSuccess, now))

		if response.IntervalSeconds > 0 {
			rows = append(rows, terminal.Row{Label: "Interval", Value: ui.Duration(time.Duration(response.IntervalSeconds) * time.Second)})
		}
	}

	ui.Rows(append(rows,
		terminal.Row{Label: "API URL", Value: response.ServerURL},
		terminal.Row{Label: "Version", Value: response.Version})...)

	if command != "" {
		ui.Next(lead, command)
	}
}

// asRoot is how the current user runs a command that needs root. The agent's
// container has no sudo, but there the user already is root.
func asRoot(command string) string {
	if os.Geteuid() == 0 {
		return command
	}

	return "sudo " + command
}

// daemonCheck is where to look when the agent doesn't answer.
func daemonCheck() (lead, command string) {
	if _, err := exec.LookPath("systemctl"); err != nil {
		return "Check the agent process, or its container's logs from the host:", "docker logs <container>"
	}

	return "Check the service:", "systemctl status limpet-agent"
}

// daemonGuidance is daemonCheck as a sentence, for JSON output.
func daemonGuidance() string {
	if _, err := exec.LookPath("systemctl"); err != nil {
		return "Check the agent process and its logs. In Docker, run docker logs <container> on the host."
	}

	return "Check the service with systemctl status limpet-agent"
}
