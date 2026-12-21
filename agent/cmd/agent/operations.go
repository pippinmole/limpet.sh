package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/pippinmole/limpet.sh/agent/internal/control"
	"github.com/pippinmole/limpet.sh/agent/internal/terminal"
)

type pendingOperation struct {
	done     chan struct{}
	response control.Response
}

type operations struct {
	wake chan string
	mu   sync.Mutex
	work map[string]*pendingOperation
}

func newOperations() *operations {
	return &operations{wake: make(chan string, 1), work: make(map[string]*pendingOperation)}
}

func (o *operations) request(op string) control.Response {
	o.mu.Lock()

	pending, queued := o.work[op]
	if !queued {
		pending = &pendingOperation{done: make(chan struct{})}
		o.work[op] = pending
	}
	o.mu.Unlock()

	if !queued {
		o.wake <- op
	}

	<-pending.done

	return pending.response
}

func (o *operations) complete(op string, response control.Response) {
	o.mu.Lock()
	defer o.mu.Unlock()

	pending := o.work[op]
	if pending == nil {
		return
	}

	delete(o.work, op)

	pending.response = response
	close(pending.done)
}

type operationOptions struct {
	serverSet             bool
	tokenFile, server     string
	force, localOnly, yes bool
}

func confirmLogout(options operationOptions, jsonMode bool, renderer *terminal.Renderer) error {
	stderr := renderer.Err

	if options.yes {
		return nil
	}

	if jsonMode || options.tokenFile == "-" || !canPromptForToken(os.Stdin, stderr) {
		return errors.New("pass --yes to confirm logout without an interactive terminal")
	}

	switch {
	case options.force:
		renderer.Confirm("Replace this enrollment?", "This revokes the agent before enrolling again.", "If enrollment fails, this host stays logged out.")
	case options.localOnly:
		renderer.Confirm("Log out locally?", "This only clears the credentials on this host.", "Revoke this agent in the dashboard to prevent further use.")
	default:
		renderer.Confirm("Log out of Limpet?", "This stops reporting and revokes this agent.", "Your hosts and history are kept.")
	}

	var answer string
	if _, err := fmt.Fscanln(os.Stdin, &answer); err != nil || (!strings.EqualFold(answer, "y") && !strings.EqualFold(answer, "yes")) {
		return errors.New("logout canceled")
	}

	return nil
}

const rootRequired = "this command needs root"

func runOperation(socketPath, op string, options operationOptions, plain, asJSON bool, stdout, stderr io.Writer) int {
	ui := terminal.New(stdout, stderr, plain || asJSON)

	ui.Gap(stderr)
	defer ui.Gap(stderr)

	if os.Geteuid() != 0 {
		if asJSON {
			_ = json.NewEncoder(stdout).Encode(control.Response{Error: "root required"})
		} else {
			ui.Error(rootRequired, "", "sudo limpet "+op)
		}

		return 1
	}

	var (
		result   control.Response
		progress *terminal.Progress
	)

	if op == "up" {
		result = runUp(socketPath, options, ui, asJSON, &progress)
	} else {
		result = callOperation(socketPath, op, options, ui, asJSON, &progress)
	}

	progress.Stop()

	if op == "logout" && result.Error == "" {
		result.Hint = loginHint
	}

	switch {
	case asJSON:
		if err := json.NewEncoder(stdout).Encode(result); err != nil {
			return 1
		}
	case result.Error == daemonUnavailable:
		unreachable(ui)
	case result.Error != "":
		showError(ui, result.Error, result.Hint)
	default:
		showResult(socketPath, op, result.State, ui)
	}

	if result.Error != "" {
		return 1
	}

	return 0
}

const daemonUnavailable = "daemon unavailable"

func callOperation(socketPath, op string, options operationOptions, ui *terminal.Renderer, asJSON bool, progress **terminal.Progress) control.Response {
	if op == "logout" {
		if err := confirmLogout(options, asJSON, ui); err != nil {
			return control.Response{Error: err.Error()}
		}

		if !options.yes {
			ui.Gap(ui.Err)
		}

		if options.localOnly {
			op = "logout-local"
		}
	}

	if !asJSON {
		*progress = ui.Step(map[string]string{
			"sync": "Collecting and sending a fresh report", "down": "Pausing reporting",
			"logout": "Logging out", "logout-local": "Logging out",
		}[op])
	}

	result, err := control.Call(socketPath, op)
	if err != nil {
		return control.Response{Error: daemonUnavailable}
	}

	if result.Error == "" && result.State == "" {
		result.Error = "operation failed"
	}

	return result
}

// showResult prints what an operation did, and what to do next.
func showResult(socketPath, op, state string, ui *terminal.Renderer) {
	switch op {
	case "sync":
		showSync(ui, state)
	case "down":
		ui.Success(state + ". It stays paused across restarts.")
		ui.Next("Resume reporting:", "sudo limpet up")
	case "logout":
		if state == logoutComplete {
			ui.Success("Credentials revoked")
			ui.Success("Local credentials cleared")
		} else {
			done, warning, _ := strings.Cut(state, ". ")
			ui.Success(done)

			if warning != "" {
				ui.Warn(warning)
			}
		}

		ui.Next("To reconnect, create a token in the dashboard ("+installPath(ui)+"), then:", "sudo limpet up")
	case "up":
		ui.Success(state)

		if state != firstReportSent {
			return
		}

		lead := "This host is now reporting. Check on it any time:"

		if status, err := control.Call(socketPath, "status"); err == nil && status.IntervalSeconds > 0 {
			interval := ui.Duration(time.Duration(status.IntervalSeconds) * time.Second)
			lead = "This host now reports every " + interval + ". Check on it any time:"
		}

		ui.Next(lead, "limpet status")
	default:
		ui.Success(state)
	}
}

// showSync prints the daemon's one-line summary (see syncSummary) as a result
// with what was collected below it, and anything that needs attention after it.
func showSync(ui *terminal.Renderer, state string) {
	var collected string

	var attention []string

	for part := range strings.SplitSeq(state, ". ") {
		if counts, ok := strings.CutPrefix(part, "Collected "); ok {
			collected = counts
		} else if part == "Reboot required" {
			attention = append(attention, "This host needs a reboot")
		} else if part != "Report sent" {
			attention = append(attention, part)
		}
	}

	ui.Success("Report sent")

	if collected != "" {
		ui.Detail(collected)
	}

	if len(attention) > 0 {
		ui.Gap(ui.Out)
	}

	for _, message := range attention {
		ui.Warn(message)
	}
}

// showError prints a daemon error: its first sentence, then the rest and any hint below it.
func showError(ui *terminal.Renderer, message, hint string) {
	first, rest, _ := strings.Cut(message, ". ")
	if rest != "" && !strings.HasSuffix(rest, ".") {
		rest += "."
	}

	if hint == loginHint {
		ui.Error(first, rest, "")
		ui.Gap(ui.Err)
		ui.Note("Create a new token in the dashboard: " + installPath(ui))
		ui.Note("Then run sudo limpet up")

		return
	}

	ui.Error(first, strings.TrimSpace(rest+" "+hint), "")
}

func unreachable(ui *terminal.Renderer) {
	lead, command := daemonCheck()
	ui.Error("can't reach the agent", lead, command)
}

// installPath is where the dashboard creates enrollment tokens.
func installPath(ui *terminal.Renderer) string {
	if ui.Plain {
		return "Limpets > Install a limpet"
	}

	return "Limpets → Install a limpet"
}

const firstReportSent = "First report sent"

func firstUp(socketPath, token, server string, force bool, ui *terminal.Renderer, jsonMode bool, progress **terminal.Progress) control.Response {
	if !jsonMode {
		*progress = ui.Step("Enrolling")
	}

	result, err := control.Enroll(socketPath, token, server, force)
	if err != nil {
		return control.Response{Error: daemonUnavailable}
	}

	if result.Error != "" {
		return result
	}

	if !jsonMode {
		(*progress).Finish("Enrolled")
		*progress = ui.Step("Sending the first report")
	}

	for deadline := time.Now().Add(time.Minute); time.Now().Before(deadline); {
		status, err := control.Call(socketPath, "status")
		if err != nil || status.State == "upload failed" || status.State == "paused" {
			break
		}

		if status.LastSuccess != "" {
			return control.Response{State: firstReportSent}
		}

		time.Sleep(250 * time.Millisecond)
	}

	return control.Response{State: "enrolled", Error: "credentials saved, first upload unconfirmed"}
}
