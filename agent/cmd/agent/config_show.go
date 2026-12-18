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
			renderer.Error("Daemon unavailable", "Check the service with systemctl status limpet-agent")
		}

		return 1
	}

	if asJSON {
		settings := struct {
			IntervalSeconds int  `json:"interval_seconds"`
			Docker          bool `json:"docker"`
		}{
			IntervalSeconds: response.IntervalSeconds,
			Docker:          response.Docker,
		}
		if err := json.NewEncoder(stdout).Encode(settings); err != nil {
			return 1
		}

		return 0
	}

	docker := "disabled"
	if response.Docker {
		docker = "enabled"
	}

	if _, err := fmt.Fprintf(stdout, "  %-17s %s\n  %-17s %s\n",
		"Interval", (time.Duration(response.IntervalSeconds) * time.Second).String(),
		"Docker collection", docker); err != nil {
		return 1
	}

	return 0
}
