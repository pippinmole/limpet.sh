package main

import (
	"encoding/json"
	"fmt"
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
		ui := terminal.New(stdout, stderr, plain)
		defer ui.Frame("limpet status")()

		renderStatus(ui, response)
	}

	if response.State == "daemon unavailable" {
		return 1
	}

	return 0
}

func renderStatus(renderer *terminal.Renderer, response control.Response) {
	run := func(command, purpose string) {
		if os.Geteuid() != 0 {
			command = "sudo " + command
		}

		renderer.Line(renderer.Out, fmt.Sprintf("  Run %s to %s.", renderer.Command(command), purpose))
	}

	switch response.State {
	case "daemon unavailable":
		renderer.Warn("Daemon unavailable")
		renderer.Line(renderer.Out, "  "+daemonGuidance())

		return
	case "reporting":
		renderer.Success("Reporting")
	case "paused":
		renderer.Warn("Paused")
	case "unconfigured":
		renderer.Warn("Unconfigured")
	case "unenrolled":
		renderer.Warn("Unenrolled")
	case "awaiting first push":
		renderer.Warn("Awaiting first push")
	case "upload failed":
		renderer.Warn("Upload failed")
	}

	row := func(label, value string) {
		if value != "" {
			renderer.Line(renderer.Out, fmt.Sprintf("  %-14s %s", label, terminal.Clean(value)))
		}
	}
	row("API URL", response.ServerURL)
	row("Daemon version", response.Version)

	if response.State == "unconfigured" {
		run("limpet up", "configure and enroll this host")
		return
	}

	if response.State == "unenrolled" {
		run("limpet up", "enroll this host")
		return
	}

	if response.IntervalSeconds > 0 {
		row("Interval", (time.Duration(response.IntervalSeconds) * time.Second).String())
	}

	row("Last attempt", response.LastAttempt)
	row("Last accepted", response.LastSuccess)
	row("Upload error", response.Error)

	switch response.State {
	case "paused":
		run("limpet up", "resume reporting")
	case "upload failed":
		run("limpet sync", "retry the upload")
	}
}

func daemonGuidance() string {
	if _, err := exec.LookPath("systemctl"); err != nil {
		return "Check the agent process and its logs. In Docker, run docker logs <container> on the host."
	}

	return "Check the service with systemctl status limpet-agent"
}
