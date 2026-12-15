package transport

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/pippinmole/upkeep.sh/agent/internal/collector"
)

func TestPushSnapshotRotateSignal(t *testing.T) {
	signal := false

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/snapshots" || r.Header.Get("X-Agent-ID") != "a" || r.Header.Get("Authorization") != "Bearer s" {
			http.Error(w, "invalid credentials", http.StatusUnauthorized)
			return
		}

		if r.Header.Get("X-Upkeep-Host-Ref") != "local" {
			t.Error("missing host ref")
		}

		if signal {
			w.Header().Set(RotateHeader, "1")
		}

		w.WriteHeader(http.StatusAccepted)
	}))
	defer srv.Close()

	c := New(srv.URL)

	res, err := c.PushSnapshot("a", "s", &collector.Snapshot{Host: collector.Host{Ref: "local"}})
	if err != nil || res.RotateCredentials {
		t.Errorf("no signal: %+v, %v", res, err)
	}

	signal = true

	res, err = c.PushSnapshot("a", "s", &collector.Snapshot{Host: collector.Host{Ref: "local"}})
	if err != nil || !res.RotateCredentials {
		t.Errorf("signal: %+v, %v", res, err)
	}

	if _, err := c.PushSnapshot("a", "wrong", &collector.Snapshot{Host: collector.Host{Ref: "local"}}); err == nil {
		t.Error("401 not reported")
	}
}

func TestRotateCredentialsRejectsMismatchedAgent(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"agent_id":"someone-else","agent_secret":"x"}`))
	}))
	defer srv.Close()

	if _, err := New(srv.URL).RotateCredentials("a", "s"); err == nil {
		t.Error("accepted a response for another agent")
	}
}

func TestRetryAfter(t *testing.T) {
	for header, want := range map[string]time.Duration{"7": 7, "": 60, "61": 60, "invalid": 60, "-2": 60} {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Retry-After", header)
			w.WriteHeader(http.StatusTooManyRequests)
		}))
		_, err := New(srv.URL).PushSnapshot("agent", "secret", &collector.Snapshot{})
		srv.Close()

		var retry *RetryAfterError
		if !errors.As(err, &retry) || retry.After != want*time.Second {
			t.Fatalf("%q: %v", header, err)
		}
	}
}
