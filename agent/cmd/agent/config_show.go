package main

import (
	"encoding/json"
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
			renderer.Gap(stderr)
			unreachable(renderer)
			renderer.Gap(stderr)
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

	server := response.ServerURL
	if server == "" {
		server = "Not configured"
	}

	docker := "Off"
	if response.Docker {
		docker = "On"
	}

	renderer.Gap(stdout)
	renderer.Rows(
		terminal.Row{Label: "API URL", Value: server},
		terminal.Row{Label: "Interval", Value: renderer.Duration(time.Duration(response.IntervalSeconds) * time.Second)},
		terminal.Row{Label: "Docker collection", Value: docker},
	)
	renderer.Gap(stdout)

	return 0
}
