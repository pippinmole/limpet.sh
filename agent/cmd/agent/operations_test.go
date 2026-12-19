package main

import (
	"testing"
	"testing/synctest"

	"github.com/pippinmole/limpet.sh/agent/internal/control"
)

func TestOperationsCoalesceRotation(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		ops := newOperations()
		results := make(chan control.Response, 3)
		request := func() { results <- ops.request("rotate") }

		go request()
		go request()

		if op := <-ops.wake; op != "rotate" {
			t.Fatalf("unexpected wake %q", op)
		}
		// A request arriving after the daemon picked up rotation shares it too.
		go request()

		synctest.Wait()

		select {
		case op := <-ops.wake:
			t.Errorf("overlapping request queued another %q", op)
		default:
		}

		select {
		case result := <-results:
			t.Errorf("request completed before rotation: %+v", result)
		default:
		}

		failure := control.Response{Error: "rotation failed"}
		ops.complete("rotate", failure)

		for range 3 {
			if result := <-results; result != failure {
				t.Errorf("request got %+v, want %+v", result, failure)
			}
		}

		go request()

		if op := <-ops.wake; op != "rotate" {
			t.Fatalf("unexpected retry wake %q", op)
		}

		success := control.Response{State: "credentials rotated"}
		ops.complete("rotate", success)

		if result := <-results; result != success {
			t.Errorf("retry got %+v, want %+v", result, success)
		}
	})
}
