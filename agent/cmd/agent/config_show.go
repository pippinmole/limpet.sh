package main

import (
	"encoding/json"
	"fmt"
	"io"
	"time"

	"github.com/pippinmole/limpet.sh/agent/internal/control"
	"github.com/pippinmole/limpet.sh/agent/internal/terminal"
)

func showConfig(socketPath string, plain, asJSON bool, stdout, stderr io.Writer) int {
	renderer := terminal.New(stdout, stderr, plain || asJSON)

	response, err := control.Call(socketPath, "config")
	if err != nil {
		if asJSON {
			_ = json.NewEncoder(stdout).Encode(struct {
				Error string `json:"error"`
			}{"daemon unavailable"})
		} else {
			renderer.Error("Daemon unavailable", daemonGuidance())
		}

		return 1
	}

	if asJSON {
		settings := struct {
			ServerURL       string `json:"server_url,omitempty"`
			IntervalSeconds int    `json:"interval_seconds"`
			Docker          bool   `json:"docker"`
		}{
			ServerURL:       response.ServerURL,
			IntervalSeconds: response.IntervalSeconds,
			Docker:          response.Docker,
		}
		if err := json.NewEncoder(stdout).Encode(settings); err != nil {
			return 1
		}

		return 0
	}

	if !renderer.Plain {
		renderer.Heading("Configuration")
	}

	server := response.ServerURL
	if server == "" {
		server = "Not configured"
	}

	docker := "disabled"
	if response.Docker {
		docker = "enabled"
	}

	if _, err := fmt.Fprintf(stdout, "  %-17s %s\n  %-17s %s\n  %-17s %s\n",
		"API URL", renderer.Command(server),
		"Interval", (time.Duration(response.IntervalSeconds) * time.Second).String(),
		"Docker collection", docker); err != nil {
		return 1
	}

	return 0
}
