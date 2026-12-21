package main

import (
	"bufio"
	"os"
	"strings"

	"github.com/pippinmole/limpet.sh/agent/internal/control"
	"github.com/pippinmole/limpet.sh/agent/internal/terminal"
)

func runUp(socketPath string, options operationOptions, ui *terminal.Renderer, jsonMode bool, progress **terminal.Progress) control.Response {
	status, err := control.Call(socketPath, "status")
	if err != nil {
		return control.Response{Error: "daemon unavailable", Hint: daemonGuidance()}
	}

	enrolled := status.State != "unconfigured" && status.State != "unenrolled"

	server := status.ServerURL
	if options.server != "" || options.serverSet {
		server, err = parseServer(options.server)
		if err != nil {
			return control.Response{Error: err.Error()}
		}

		if enrolled && server != status.ServerURL {
			return control.Response{Error: "Log out with sudo limpet logout before changing the API URL"}
		}
	}

	if enrolled && !options.force {
		if options.tokenFile != "" {
			return control.Response{Error: "already enrolled"}
		}

		result, err := control.Call(socketPath, "up")
		if err != nil {
			return control.Response{Error: "daemon unavailable", Hint: daemonGuidance()}
		}

		if result.Error == "" && result.State == "" {
			return control.Response{Error: "operation failed"}
		}

		return result
	}

	interactive := !jsonMode && options.tokenFile == "" && canPromptForToken(os.Stdin, ui.Err)
	if interactive {
		ui.Heading(ui.Err, "Connect this host")
	}

	if server == "" && status.State == "unconfigured" {
		if !interactive {
			return control.Response{State: "unconfigured", Error: "supply the API URL with --server URL or run sudo limpet up in a terminal"}
		}

		if err := ui.Ask("API URL", ""); err != nil {
			return control.Response{Error: "cannot display the API URL prompt"}
		}

		line, err := bufio.NewReader(os.Stdin).ReadSlice('\n')
		if err != nil {
			return control.Response{Error: "cannot read API URL"}
		}

		server, err = parseServer(strings.TrimSpace(string(line)))
		if err != nil {
			return control.Response{Error: err.Error()}
		}
	}

	if !interactive && options.tokenFile == "" {
		return control.Response{Error: "use --token-file PATH or --token-file - to supply a fresh enrollment token"}
	}

	if interactive && server != "" {
		// Pasting a token sends it to this server, so always name it.
		progress := ui.Step("Connecting to " + server)
		err := checkServer(server)

		progress.Stop()

		if err != nil {
			hint := "Retry with sudo limpet up --server URL"
			if enrolled {
				hint = "Check limpet status and retry when the API is available."
			}

			return control.Response{Error: err.Error(), Hint: hint}
		}

		ui.Success("Connected to " + server)
	}

	if server != status.ServerURL {
		if err := saveServer(socketPath, server); err != nil {
			return control.Response{Error: err.Error()}
		}
	}

	if options.force && enrolled {
		if err := confirmLogout(options, jsonMode, ui); err != nil {
			return control.Response{Error: err.Error()}
		}
	}

	var token string

	if interactive {
		ui.Gap(ui.Err)
		ui.Note("Get a token in the dashboard: " + installPath(ui))

		token, err = promptForToken(os.Stdin, ui)
	} else {
		token, err = readToken(options.tokenFile, os.Stdin)
	}

	if err != nil {
		return control.Response{Error: err.Error()}
	}

	result := firstUp(socketPath, token, server, options.force && enrolled, ui, jsonMode, progress)
	if result.Error != "" && result.Hint == "" {
		result.Hint = "Run limpet status to check the agent."
	}

	return result
}
