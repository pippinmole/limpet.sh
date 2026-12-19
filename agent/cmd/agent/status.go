package main

import (
	"encoding/json"
	"fmt"
	"io"
	"time"

	"github.com/pippinmole/limpet.sh/agent/internal/control"
	"github.com/pippinmole/limpet.sh/agent/internal/terminal"
)

func showStatus(socketPath string, plain, asJSON bool, stdout, stderr io.Writer) int {
	response, err := control.Call(socketPath, "status")
	switch response.State {
	case "paused", "unenrolled", "awaiting first push", "reporting", "upload failed":
	default:
		response = control.Response{State: "daemon unavailable"}
	}

	if err != nil {
		response = control.Response{State: "daemon unavailable"}
	}

	if asJSON {
		// Project the status fields explicitly so config fields stay out of this output.
		result := struct {
			State           string `json:"state"`
			Version         string `json:"version,omitempty"`
			IntervalSeconds int    `json:"interval_seconds,omitempty"`
			LastAttempt     string `json:"last_attempt,omitempty"`
			LastSuccess     string `json:"last_success,omitempty"`
			Error           string `json:"error,omitempty"`
		}{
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
		renderStatus(terminal.New(stdout, stderr, plain), response)
	}

	if response.State == "daemon unavailable" {
		return 1
	}

	return 0
}

func renderStatus(renderer *terminal.Renderer, response control.Response) {
	switch response.State {
	case "daemon unavailable":
		renderer.Warn("Daemon unavailable")
		fmt.Fprintln(renderer.Out, "  Check the service with systemctl status limpet-agent")

		return
	case "reporting":
		renderer.Success("Reporting")
	case "paused":
		renderer.Warn("Paused")
	case "unenrolled":
		renderer.Warn("Unenrolled")
	case "awaiting first push":
		renderer.Warn("Awaiting first push")
	case "upload failed":
		renderer.Warn("Upload failed")
	}

	interval := "unknown"
	if response.IntervalSeconds > 0 {
		interval = (time.Duration(response.IntervalSeconds) * time.Second).String()
	}

	row := func(label, value string) {
		if value == "" {
			value = "unknown"
		}

		fmt.Fprintf(renderer.Out, "  %-14s %s\n", label, terminal.Clean(value))
	}
	row("Daemon version", response.Version)
	row("Interval", interval)
	row("Last attempt", response.LastAttempt)
	row("Last accepted", response.LastSuccess)

	if response.Error != "" {
		row("Upload error", response.Error)
	}
}
