//go:build preview

package main

import (
	"os"
	"testing"
	"time"

	"github.com/pippinmole/limpet.sh/agent/internal/control"
	"github.com/pippinmole/limpet.sh/agent/internal/terminal"
)

// The preview binary runs the wizard directly, without the test runner's PASS line.
func TestMain(m *testing.M) {
	if os.Getenv("LIMPET_PREVIEW") == "1" {
		os.Exit(previewUp())
	}
	os.Exit(m.Run())
}
func previewUp() int {
	if !canPromptForToken(os.Stdin, os.Stderr) {
		return 1
	}

	ui := terminal.New(os.Stdout, os.Stderr, false)

	var enrolled bool

	backend := upBackend{
		call: func(_, _ string) (control.Response, error) {
			if enrolled {
				time.Sleep(time.Second)
				return control.Response{State: "reporting", LastSuccess: "now"}, nil
			}

			return control.Response{State: "unconfigured"}, nil
		},
		check: func(string) error { time.Sleep(650 * time.Millisecond); return nil },
		save:  func(string, string) error { return nil },
		enroll: func(_, token, _ string, _ bool) (control.Response, error) {
			time.Sleep(800 * time.Millisecond)

			if token == "reject" {
				return control.Response{State: "unenrolled", Error: "Enrollment token rejected. Try a fresh token.", Hint: "Generate a fresh token and run sudo limpet up again."}, nil
			}

			enrolled = true

			return control.Response{State: "enrolled"}, nil
		},
	}

	var progress *terminal.Progress

	result := backend.run("", operationOptions{}, ui, false, &progress)
	defer ui.Frame("limpet up  ·  Preview")()
	return finishOperation(ui, "up", operationOptions{}, false, result, progress, "")
}
