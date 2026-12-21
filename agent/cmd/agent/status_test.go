package main

import (
	"bytes"
	"encoding/json"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/pippinmole/limpet.sh/agent/internal/control"
	"github.com/pippinmole/limpet.sh/agent/internal/terminal"
)

func TestStatusDisplaysDaemonState(t *testing.T) {
	sudo := ""
	if os.Geteuid() != 0 {
		sudo = "sudo "
	}

	for _, tc := range []struct {
		state, summary, guidance string
	}{
		{"unconfigured", "Not configured", "Configure and enroll this host:\n  $ " + sudo + "limpet up"},
		{"paused", "Paused", "Resume reporting:\n  $ " + sudo + "limpet up"},
		{"unenrolled", "Not enrolled", "Enroll this host:\n  $ " + sudo + "limpet up"},
		{"awaiting first push", "Waiting for the first report", ""},
		{"reporting", "Reporting", ""},
		{"upload failed", "Upload failed", "Retry now:\n  $ " + sudo + "limpet sync"},
	} {
		t.Run(tc.state, func(t *testing.T) {
			path := statusTestSocket(t)
			response := control.Response{State: tc.state, Version: "v1.2.3", IntervalSeconds: 1800}
			serveStatusOnce(t, path, response)

			var stdout, stderr bytes.Buffer

			code := dispatchAt(path, []string{"--plain", "status"}, &stdout, &stderr)
			for _, expected := range []string{tc.summary, "v1.2.3", tc.guidance} {
				if !strings.Contains(stdout.String(), expected) {
					t.Errorf("status missing %q in %q", expected, stdout.String())
				}
			}

			if gotInterval := strings.Contains(stdout.String(), "30m\n"); gotInterval != (tc.state != "unenrolled" && tc.state != "unconfigured") {
				t.Errorf("unexpected interval visibility in %q", stdout.String())
			}

			for _, unexpected := range []string{"Last attempt", "Last accepted", "unknown"} {
				if strings.Contains(stdout.String(), unexpected) {
					t.Errorf("status contains %q in %q", unexpected, stdout.String())
				}
			}

			if code != 0 || stderr.Len() != 0 || strings.Contains(stdout.String(), "\x1b") {
				t.Fatalf("exit %d, stdout %q, stderr %q", code, stdout.String(), stderr.String())
			}
		})
	}
}

func TestStatusDisplaysKnownUploadDetails(t *testing.T) {
	path := statusTestSocket(t)
	serveStatusOnce(t, path, control.Response{
		ServerURL:   "https://api.example.org",
		State:       "upload failed",
		LastAttempt: "2026-12-18T12:30:00Z",
		LastSuccess: "2026-12-18T12:00:00Z",
		Error:       "timeout",
	})

	var stdout, stderr bytes.Buffer

	code := dispatchAt(path, []string{"status"}, &stdout, &stderr)
	for _, expected := range []string{
		"API URL         https://api.example.org\n",
		"Last attempt    2026-12-18T12:30:00Z\n",
		"Last accepted   2026-12-18T12:00:00Z\n",
		"Upload failed\n  timeout\n",
	} {
		if !strings.Contains(stdout.String(), expected) {
			t.Errorf("status missing %q in %q", expected, stdout.String())
		}
	}

	if code != 0 || stderr.Len() != 0 || strings.Contains(stdout.String(), "\x1b") {
		t.Fatalf("exit %d, stdout %q, stderr %q", code, stdout.String(), stderr.String())
	}
}

func TestStatusStyled(t *testing.T) {
	var out bytes.Buffer

	renderStatus(&terminal.Renderer{Out: &out, Err: &out}, control.Response{
		ServerURL: "https://api.example.org", State: "reporting", Version: "1.2.3", IntervalSeconds: 5400,
		LastAttempt: "2026-12-18T12:00:00Z", LastSuccess: "2026-12-18T12:00:01Z",
	}, time.Date(2026, time.December, 18, 12, 2, 30, 0, time.UTC))

	want := "\n  \x1b[32m●\x1b[0m \x1b[1mReporting\x1b[0m\n\n" +
		"  Last accepted   2 minutes ago  \x1b[2m2026-12-18 12:00 UTC\x1b[0m\n" +
		"  Interval        1 hour 30 minutes\n" +
		"  API URL         https://api.example.org\n" +
		"  Version         1.2.3\n\n"
	if out.String() != want {
		t.Fatalf("got %q, want %q", out.String(), want)
	}
}

func TestStatusUnavailable(t *testing.T) {
	for _, tc := range []string{"missing socket", "stale socket", "older daemon"} {
		t.Run(tc, func(t *testing.T) {
			path := statusTestSocket(t)

			switch tc {
			case "stale socket":
				listener, err := net.ListenUnix("unix", &net.UnixAddr{Name: path, Net: "unix"})
				if err != nil {
					t.Fatal(err)
				}

				listener.SetUnlinkOnClose(false)

				if err := listener.Close(); err != nil {
					t.Fatal(err)
				}
			case "older daemon":
				serveStatusOnce(t, path, control.Response{Version: "v1.0.0"})
			}

			var stdout, stderr bytes.Buffer

			code := dispatchAt(path, []string{"status", "--json"}, &stdout, &stderr)
			if code != 1 || stdout.String() != "{\"state\":\"daemon unavailable\"}\n" || stderr.Len() != 0 {
				t.Fatalf("exit %d, stdout %q, stderr %q", code, stdout.String(), stderr.String())
			}
		})
	}
}

func TestStatusJSONPreservesLastAcceptedAfterFailure(t *testing.T) {
	path := statusTestSocket(t)
	response := control.Response{
		State: "upload failed", Version: "v1.2.3", IntervalSeconds: 1800,
		LastAttempt: "2026-12-18T12:30:00Z", LastSuccess: "2026-12-18T12:00:00Z",
		Error: "timeout", Docker: true,
	}
	serveStatusOnce(t, path, response)

	var stdout, stderr bytes.Buffer

	code := dispatchAt(path, []string{"status", "--json"}, &stdout, &stderr)
	response.Docker = false

	var got control.Response
	if err := json.Unmarshal(stdout.Bytes(), &got); err != nil {
		t.Fatal(err)
	}

	if code != 0 || stderr.Len() != 0 || got != response {
		t.Fatalf("exit %d, status %+v, stderr %q", code, got, stderr.String())
	}
}

func serveStatusOnce(t *testing.T, path string, response control.Response) {
	t.Helper()

	listener, err := net.Listen("unix", path)
	if err != nil {
		t.Fatal(err)
	}

	t.Cleanup(func() { listener.Close() })

	go func() {
		conn, err := listener.Accept()
		if err != nil {
			return
		}
		defer conn.Close()

		var request struct {
			Operation string `json:"operation"`
		}
		if err := json.NewDecoder(conn).Decode(&request); err == nil && request.Operation == "status" {
			_ = json.NewEncoder(conn).Encode(response)
		}
	}()
}

func statusTestSocket(t *testing.T) string {
	t.Helper()
	// Unix socket paths have a short limit, especially on macOS.
	dir, err := os.MkdirTemp("/tmp", "limpet-status-") //nolint:usetesting // Keep the Unix socket path below the macOS limit.
	if err != nil {
		t.Fatal(err)
	}

	t.Cleanup(func() { os.RemoveAll(dir) })

	return filepath.Join(dir, "control.sock")
}
