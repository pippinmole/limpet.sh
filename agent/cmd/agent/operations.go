package main

import (
	"encoding/json"
	"io"
	"os"
	"sync"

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

func runOperation(op string, plain, asJSON bool, stdout, stderr io.Writer) int {
	renderer := terminal.New(stdout, stderr, plain || asJSON)

	var (
		err      error
		progress *terminal.Progress
		result   control.Response
		guidance string
	)

	if os.Geteuid() != 0 {
		result.Error = "root required"
		guidance = "Run sudo limpet " + op
	} else {
		if !asJSON {
			progress = renderer.Step(map[string]string{"sync": "Collecting and sending a fresh report", "rotate": "Rotating credentials", "down": "Pausing reporting", "up": "Resuming reporting"}[op])
		}

		result, err = control.Call(control.SocketPath, op)
		switch {
		case err != nil:
			result = control.Response{Error: "daemon unavailable"}
			guidance = "Check the service with systemctl status limpet-agent"
		case result.Error != "" || result.State == "":
			if result.Error == "" {
				result.Error = "operation failed"
			}

			guidance = "Check the logs with journalctl -u limpet-agent"
		}
	}

	switch {
	case asJSON:
		if err := json.NewEncoder(stdout).Encode(result); err != nil {
			return 1
		}
	case result.Error == "":
		progress.Finish(true, result.State)
	case progress == nil:
		renderer.Error(op+" requires root", guidance)
	default:
		progress.Finish(false, result.Error+". "+guidance)
	}

	if result.Error != "" {
		return 1
	}

	return 0
}
