package main

import (
	"encoding/json"
	"io"
	"os"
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

func runOperation(op, tokenFile string, plain, asJSON bool, stdout, stderr io.Writer) int {
	renderer := terminal.New(stdout, stderr, plain || asJSON)

	var (
		err      error
		progress *terminal.Progress
		result   control.Response
		guidance string
	)

	switch {
	case os.Geteuid() != 0:
		result.Error = "root required"
		guidance = "Run sudo limpet " + op
	case tokenFile != "":
		token, readErr := readToken(tokenFile, os.Stdin)
		if readErr != nil {
			result.Error = readErr.Error()
			break
		}

		result = firstUp(token, renderer, asJSON, &progress)
		guidance = "Run limpet status to check the agent."
	default:
		prompt := op == "up" && !asJSON && canPromptForToken(os.Stdin, renderer.Err)
		if !asJSON && !prompt {
			progress = renderer.Step(map[string]string{"sync": "Collecting and sending a fresh report", "rotate": "Rotating credentials", "down": "Pausing reporting", "up": "Resuming reporting"}[op])
		}

		result, err = control.Call(control.SocketPath, op)
		switch {
		case err != nil:
			result = control.Response{Error: "daemon unavailable"}
			guidance = daemonGuidance()
		case prompt && result.State == "unenrolled":
			renderer.Banner(renderer.Err)

			token, promptErr := promptForToken(os.Stdin, renderer.Err)
			if promptErr != nil {
				result.Error = promptErr.Error()
				break
			}

			result = firstUp(token, renderer, false, &progress)
			guidance = "Run limpet status to check the agent."
		case result.Error != "" || result.State == "":
			if result.Error == "" {
				result.Error = "operation failed"
			}
		}
	}

	switch {
	case asJSON:
		if err := json.NewEncoder(stdout).Encode(result); err != nil {
			return 1
		}
	case result.Error == "" && progress != nil:
		progress.Finish(true, result.State)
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

	if result.Error != "" {
		return 1
	}

	return 0
}

func firstUp(token string, ui *terminal.Renderer, jsonMode bool, progress **terminal.Progress) control.Response {
	if !jsonMode {
		*progress = ui.Step("Enrolling")
	}

	result, err := control.Enroll(control.SocketPath, token)
	if err != nil {
		return control.Response{Error: "daemon unavailable"}
	}

	if result.Error != "" {
		return result
	}

	if !jsonMode {
		(*progress).Finish(true, "Enrolled")
		*progress = ui.Step("Collecting and uploading the first report")
	}

	for deadline := time.Now().Add(time.Minute); time.Now().Before(deadline); {
		status, err := control.Call(control.SocketPath, "status")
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
