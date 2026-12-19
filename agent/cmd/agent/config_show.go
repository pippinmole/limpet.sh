package main

import (
	"encoding/json"
	"fmt"
	"io"
	"time"

	"charm.land/lipgloss/v2"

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
			renderConfigUnavailable(renderer, localServiceState())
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

	return renderConfig(renderer, response)
}

func renderConfig(ui *terminal.Renderer, response control.Response) int {
	server := response.ServerURL
	if server == "" {
		server = "Not configured"
	}

	docker := "disabled"
	if response.Docker {
		docker = "enabled"
	}

	interval := time.Duration(response.IntervalSeconds) * time.Second
	if ui.Plain {
		if _, err := fmt.Fprintf(ui.Out, "  %-17s %s\n  %-17s %s\n  %-17s %s\n",
			"API URL", terminal.Clean(server), "Interval", interval, "Docker collection", docker); err != nil {
			return 1
		}

		return 0
	}

	statusHeadline(ui, "6", "Active configuration", "")

	muted := lipgloss.NewStyle().Foreground(lipgloss.Color("245"))
	row := func(label, value string) {
		ui.Line(ui.Out, "  "+muted.Render(fmt.Sprintf("%-17s", label))+" "+terminal.Clean(value))
	}

	row("API URL", server)
	row("Report interval", compactDuration(interval))
	row("Docker collection", docker)

	if response.ServerURL == "" {
		ui.Line(ui.Out, "  Run "+ui.Command(asRoot("limpet up"))+" to configure and enroll this host.")
	} else {
		ui.Line(ui.Out, "  Change settings with "+ui.Command("limpet config set --help"))
	}

	return 0
}

func renderConfigUnavailable(ui *terminal.Renderer, state string) {
	ui.Error("Daemon unavailable", "")

	if renderStoppedService(ui, ui.Err, state, "limpet config show") {
		return
	}

	ui.Line(ui.Err, "  Could not read active settings from the local agent.")

	if state != "" {
		renderServiceChecks(ui, ui.Err)

		return
	}

	ui.Line(ui.Err, "  Run "+ui.Command("limpet config show")+" on the Linux host running the Limpet service.")
	ui.Line(ui.Err, "  For Docker installs, check the agent settings in your container configuration.")
}
