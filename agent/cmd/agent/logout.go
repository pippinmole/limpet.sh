package main

import (
	"errors"
	"os"
	"path/filepath"

	"github.com/pippinmole/limpet.sh/agent/internal/control"
	"github.com/pippinmole/limpet.sh/agent/internal/terminal"
	"github.com/pippinmole/limpet.sh/agent/internal/transport"
)

const logoutComplete = "Logged out. Credentials revoked and cleared."

const logoutUnconfirmed = "revocation unconfirmed. Credentials retained. Retry logout or revoke in the dashboard and run sudo limpet logout --local-only"

const logoutPauseError = "cannot clear pause state. Check local storage and retry logout"

const logoutCleanupError = "cannot clear local credentials. Check local storage and retry logout"

const loginHint = "To log back in, open Limpets > Install a limpet in the dashboard, generate a new enrollment token, run sudo limpet up and paste the token."

func logout(client *transport.Client, path string, creds storedCredentials, localOnly bool) control.Response {
	if !localOnly {
		if err := client.Logout(creds.AgentID, creds.AgentSecret); err != nil {
			return control.Response{Error: logoutUnconfirmed}
		}
	}

	dir := filepath.Dir(path)
	if err := savePaused(dir, false); err != nil {
		return control.Response{Error: logoutPauseError}
	}

	if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
		return control.Response{Error: logoutCleanupError}
	}

	if d, err := os.Open(dir); err == nil {
		_ = d.Sync()
		_ = d.Close()
	}

	if localOnly {
		return control.Response{State: "Logged out locally. The credential may still work. Revoke this agent in the dashboard."}
	}

	return control.Response{State: logoutComplete}
}

func renderLogout(ui *terminal.Renderer, options operationOptions, result control.Response, progress *terminal.Progress) int {
	title := result.Error

	var detail string

	retry := "limpet logout"
	if options.localOnly {
		retry += " --local-only"
	}

	switch result.Error {
	case "":
		title = "Logged out"
		if options.localOnly {
			title = "Logged out locally"
		}

		if result.State == "Already logged out" {
			title = result.State
		}
	case "root required":
		title = "Administrator privileges required"
	case "daemon unavailable":
		title = "Logout unconfirmed"
	case logoutUnconfirmed:
		title = "Revocation unconfirmed"
		detail = "Local credentials retained. Retry or revoke this agent in the dashboard."
	case logoutPauseError, logoutCleanupError:
		title = "Could not clear local credentials"
		if result.Error == logoutPauseError {
			title = "Could not clear the pause state"
		}

		detail = "Check local storage and permissions before retrying."
		retry = "limpet logout --local-only"
	case "logout canceled":
		title = "Logout canceled"
	default:
		if result.State == "unenrolled" || result.State == "unconfigured" {
			title = "Host not enrolled"
			detail = "There are no local credentials to clear."
		} else {
			detail = terminal.Clean(result.Hint)
		}
	}

	ok := result.Error == ""
	switch {
	case progress != nil:
		progress.Finish(ok, title)
	case ok:
		ui.Success(title)
	default:
		ui.Error(title, "")
	}

	if ok {
		switch {
		case result.State == "Already logged out":
			ui.Line(ui.Out, "  There are no local credentials to clear.")
		case options.localOnly:
			ui.Warn("The credential may still work. Revoke this agent in the dashboard.")
		default:
			ui.Line(ui.Out, "  Credentials revoked and cleared. Reporting stopped.")
		}

		ui.Line(ui.Out, "  Get a new token from Limpets > Install a limpet in the dashboard.")
		ui.Line(ui.Out, "  Enroll   "+ui.Command(asRoot("limpet up")))

		return 0
	}

	if detail != "" {
		ui.Line(ui.Err, "  "+detail)
	}

	switch result.Error {
	case "daemon unavailable":
		state := localServiceState()
		if !renderStoppedService(ui, ui.Err, state, asRoot(retry)) {
			ui.Line(ui.Err, "  Check    "+ui.Command("limpet status"))

			if state != "" {
				renderServiceChecks(ui, ui.Err)
			}
		}
	case logoutUnconfirmed:
		ui.Line(ui.Err, "  Retry    "+ui.Command(asRoot(retry)))
		ui.Line(ui.Err, "  After dashboard revocation, run "+ui.Command(asRoot("limpet logout --local-only")))
	case logoutPauseError, logoutCleanupError, "root required":
		ui.Line(ui.Err, "  Retry    "+ui.Command(asRoot(retry)))
	}

	return 1
}
