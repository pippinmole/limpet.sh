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
		renderer.Confirm("Replace this enrollment?", "This will revoke this agent before enrolling again.", "If enrollment fails, this machine will stay logged out.")
	case options.localOnly:
		renderer.Confirm("Log out locally?", "Reporting will stop. The server credential may still work.", "Revoke this agent in the dashboard to prevent further use.")
	default:
		renderer.Confirm("Log out of Limpet?", "Reporting will stop and Limpet will revoke this agent.", "Your hosts and history will be preserved.")
	}

	var answer string
	if _, err := fmt.Fscanln(os.Stdin, &answer); err != nil || (!strings.EqualFold(answer, "y") && !strings.EqualFold(answer, "yes")) {
		return errors.New("logout canceled")
	}

	return nil
}

func runOperation(socketPath, op string, options operationOptions, plain, asJSON bool, stdout, stderr io.Writer) int {
	renderer := terminal.New(stdout, stderr, plain || asJSON)

	wizard := op == "up" && os.Geteuid() == 0 && useWizard(renderer, options)
	if op == "down" {
		return runDown(socketPath, renderer, asJSON)
	}

	if op == "up" && options.tokenFile != "" && os.Geteuid() == 0 {
		defer renderer.Frame("limpet " + op)()
	}

	var (
		err      error
		progress *terminal.Progress
		result   control.Response
		guidance string
	)

	var confirmErr error
	if os.Geteuid() == 0 && op == "logout" {
		confirmErr = confirmLogout(options, asJSON, renderer)
	}

	switch {
	case confirmErr != nil:
		result.Error = confirmErr.Error()
	case os.Geteuid() != 0:
		result.Error = "root required"
		guidance = "Run sudo limpet " + op
	case op == "up":
		result = runUp(socketPath, options, renderer, asJSON, &progress)
		if wizard && (result.State == "First report sent" || result.State == "enrolled") {
			defer renderer.Frame("limpet up")()
		}
	default:
		if !renderer.Plain {
			progress = renderer.Step(map[string]string{"sync": "Collecting and sending a fresh report", "logout": "Logging out"}[op])
		}

		operation := op
		if options.localOnly {
			operation = "logout-local"
		}

		result, err = control.Call(socketPath, operation)
		switch {
		case err != nil && op == "sync" && !asJSON:
			renderSyncUnavailable(renderer, progress, err, localServiceState())

			return 1
		case err != nil:
			result = control.Response{Error: "daemon unavailable"}
			guidance = daemonGuidance()
		case result.Error != "" || result.State == "":
			if result.Error == "" {
				result.Error = "operation failed"
			}
		}
	}

	if result.Hint != "" {
		guidance = ""
	}

	if op == "logout" && result.Error == "" {
		result.Hint = loginHint
	}

	return finishOperation(renderer, op, options, asJSON, result, progress, guidance)
}

func finishOperation(renderer *terminal.Renderer, op string, options operationOptions, asJSON bool, result control.Response, progress *terminal.Progress, guidance string) int {
	stdout, stderr := renderer.Out, renderer.Err

	switch {
	case asJSON:
		if err := json.NewEncoder(stdout).Encode(result); err != nil {
			return 1
		}
	case op == "up" && result.Error == "daemon unavailable":
		renderUpUnavailable(renderer, localServiceState())
		return 1
	case op == "up" && result.State == "Reporting resumed" && result.Error == "":
		renderer.Success(result.State)
		renderer.Line(stdout, "  Check    "+renderer.Command("limpet status"))
	case op == "logout":
		return renderLogout(renderer, options, result, progress)
	case op == "up" && result.State == "First report sent" && result.Error == "" && progress == nil:
		renderer.Success("You're up and running!")
		renderer.Line(stdout, "    First report sent. Check reporting with "+renderer.Command("limpet status"))
	case result.Error == "" && progress != nil:
		progress.Finish(true, result.State)

		if op == "up" && result.State == "First report sent" {
			renderer.Line(stdout, "")
			renderer.Success("You're up and running!")

			if !renderer.Plain {
				renderer.Line(stdout, "    Check reporting with "+renderer.Command("limpet status"))
			}
		}
	case result.Error == "":
		renderer.Success(result.State)
	case progress == nil:
		renderer.Error(result.Error, guidance)
	default:
		if guidance != "" {
			guidance = ". " + guidance
		}

		progress.Finish(false, result.Error+guidance)
	}

	if result.Hint != "" && !asJSON {
		output := stdout
		if result.Error != "" {
			output = stderr
		}

		hint := terminal.Clean(result.Hint)
		if !renderer.Plain {
			hint = "  → " + strings.ReplaceAll(hint, "limpet status", renderer.Command("limpet status"))
		}

		renderer.Line(output, hint)
	}

	if result.Error != "" {
		return 1
	}

	return 0
}

func (b upBackend) firstUp(socketPath, token, server string, force bool, ui *terminal.Renderer, jsonMode bool, progress **terminal.Progress) control.Response {
	if !jsonMode {
		*progress = ui.Step("Enrolling")
	}

	result := b.submit(socketPath, token, server, force)
	if result.Error != "" {
		return result
	}

	if !jsonMode {
		(*progress).Finish(true, "Enrolled")

		*progress = ui.Step("Collecting and uploading the first report")
	}

	return b.waitForReport(socketPath)
}

func (b upBackend) waitForReport(socketPath string) control.Response {
	for deadline := time.Now().Add(time.Minute); time.Now().Before(deadline); {
		status, err := b.call(socketPath, "status")
		if err != nil || status.State == "upload failed" || status.State == "paused" {
			break
		}

		if status.LastSuccess != "" {
			return control.Response{State: "First report sent"}
		}

		time.Sleep(250 * time.Millisecond)
	}

	return control.Response{State: "enrolled", Error: "credentials saved, first upload unconfirmed"}
}
