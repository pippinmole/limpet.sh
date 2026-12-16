package main

import (
	"testing"
	"time"

	"github.com/pippinmole/limpet.sh/agent/internal/transport"
)

func TestRetryAfterOnce(t *testing.T) {
	var retry retryState

	delay := &transport.RetryAfterError{After: 7 * time.Second}
	for i, err := range []error{delay, delay, delay, nil} {
		want := []time.Duration{7 * time.Second, time.Hour, 7 * time.Second, time.Hour}[i]
		if got := retry.next(err, time.Hour); got != want {
			t.Fatalf("attempt %d: got %v, want %v", i, got, want)
		}
	}
}
