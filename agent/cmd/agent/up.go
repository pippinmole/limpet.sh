package main

import (
	"bufio"
	"fmt"
	"os"
	"strings"

	"github.com/pippinmole/limpet.sh/agent/internal/control"
	"github.com/pippinmole/limpet.sh/agent/internal/terminal"
)

type upBackend struct {
	call   func(string, string) (control.Response, error)
	check  func(string) error
	save   func(string, string) error
	enroll func(string, string, string, bool) (control.Response, error)
}

func runUp(socketPath string, options operationOptions, ui *terminal.Renderer, jsonMode bool, progress **terminal.Progress) control.Response {
	backend := upBackend{call: control.Call, check: checkServer, save: saveServer, enroll: control.Enroll}
	return backend.run(socketPath, options, ui, jsonMode, progress)
}

func (b upBackend) run(socketPath string, options operationOptions, ui *terminal.Renderer, jsonMode bool, progress **terminal.Progress) control.Response {
	status, err := b.call(socketPath, "status")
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

		result, err := b.call(socketPath, "up")
		if err != nil {
			return control.Response{Error: "daemon unavailable", Hint: daemonGuidance()}
		}

		if result.Error == "" && result.State == "" {
			return control.Response{Error: "operation failed"}
		}

		return result
	}

	interactive := !jsonMode && options.tokenFile == "" && canPromptForToken(os.Stdin, ui.Err)
	if !jsonMode && useWizard(ui, options) {
		return b.wizard(socketPath, ui, server, status.ServerURL, options.force && enrolled, options.yes)
	}

	if interactive && status.State == "unconfigured" {
		fmt.Fprint(ui.Err, "  Let's get you connected.\n\n")
	}

	if server == "" && status.State == "unconfigured" {
		if !interactive {
			return control.Response{State: "unconfigured", Error: "supply the API URL with --server URL or run sudo limpet up in a terminal"}
		}

		fmt.Fprint(ui.Err, "  ? Limpet API URL: ")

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
		fmt.Fprintln(ui.Err, "  Connecting to", ui.Command(server))

		if err := b.check(server); err != nil {
			hint := "Retry with sudo limpet up --server URL"
			if enrolled {
				hint = "Check limpet status and retry when the API is available."
			}

			return control.Response{Error: err.Error(), Hint: hint}
		}

		ui.Success("Connected to Limpet")
	}

	if server != status.ServerURL {
		if err := b.save(socketPath, server); err != nil {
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
		token, err = promptForToken(os.Stdin, ui.Err)
	} else {
		token, err = readToken(options.tokenFile, os.Stdin)
	}

	if err != nil {
		return control.Response{Error: err.Error()}
	}

	result := b.firstUp(socketPath, token, server, options.force && enrolled, ui, jsonMode, progress)
	if result.Error != "" && result.Hint == "" {
		result.Hint = "Run limpet status to check the agent."
	}

	return result
}

func (b upBackend) submit(path, token, server string, force bool) control.Response {
	result, err := b.enroll(path, token, server, force)
	if err != nil {
		return control.Response{Error: "daemon unavailable", Hint: daemonGuidance()}
	}

	return result
}

func renderUpUnavailable(ui *terminal.Renderer, state string) {
	ui.Error("Daemon unavailable", "")

	if renderStoppedService(ui, ui.Err, state, asRoot("limpet up")) {
		return
	}

	if state != "" {
		renderServiceChecks(ui, ui.Err)
		return
	}

	ui.Line(ui.Err, "  Run "+ui.Command(asRoot("limpet up"))+" on the host running the Limpet service.")
	ui.Line(ui.Err, "  For Docker, configure enrollment when creating the agent container.")
}
