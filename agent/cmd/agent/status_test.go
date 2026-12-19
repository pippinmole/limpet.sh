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

	"github.com/charmbracelet/x/ansi"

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
		{"unconfigured", "Setup required", "Run " + sudo + "limpet up to configure and enroll this host."},
		{"paused", "Reporting paused", "Run " + sudo + "limpet up to resume reporting."},
		{"unenrolled", "Host not enrolled", "Run " + sudo + "limpet up to enroll this host."},
		{"awaiting first push", "Waiting for first report", ""},
		{"reporting", "Reporting", ""},
		{"upload failed", "Upload failed", "Run " + sudo + "limpet sync to retry the upload."},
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

			if gotInterval := strings.Contains(stdout.String(), "every 30m"); gotInterval != (tc.state != "unenrolled" && tc.state != "unconfigured") {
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
		"API URL        https://api.example.org",
		"2026-12-18T12:30:00Z",
		"2026-12-18T12:00:00Z",
		"Upload failed  timeout",
	} {
		if !strings.Contains(stdout.String(), expected) {
			t.Errorf("status missing %q in %q", expected, stdout.String())
		}
	}

	if code != 0 || stderr.Len() != 0 || strings.Contains(stdout.String(), "\x1b") {
		t.Fatalf("exit %d, stdout %q, stderr %q", code, stdout.String(), stderr.String())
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

func TestStatusCompactTerminalOutput(t *testing.T) {
	var out bytes.Buffer

	ui := &terminal.Renderer{Out: &out}
	now := time.Date(2026, 12, 18, 12, 32, 25, 0, time.UTC)
	response := control.Response{
		State: "reporting", IntervalSeconds: 3600,
		LastAttempt: "2026-12-18T12:30:00Z", LastSuccess: "2026-12-18T12:30:01Z",
		ServerURL: "https://api.example.org", Version: "v1.2.3",
	}
	renderStatus(ui, response, now)

	want := `● Reporting  every 1h
  Last accepted  2m ago  (2026-12-18T12:30:01Z)
  API URL        https://api.example.org
  Daemon version v1.2.3
`
	if got := ansi.Strip(out.String()); got != want {
		t.Fatalf("unexpected status output:\n%s", got)
	}

	out.Reset()

	response.State = "upload failed"
	response.Error = "timeout\n\x1b[2J"
	renderStatus(ui, response, now)

	if got := ansi.Strip(out.String()); !strings.HasPrefix(got, "● Upload failed  timeout  [2J\n") || !strings.Contains(got, "Last attempt   2m ago") {
		t.Fatalf("unexpected failure output: %q", got)
	}
}

func TestStatusDaemonDiagnostics(t *testing.T) {
	for _, tc := range []struct {
		name  string
		state string
		want  []string
		omit  string
	}{
		{"systemd", "active", []string{"systemctl status limpet-agent --no-pager", "journalctl -u limpet-agent -n 50 --no-pager"}, "docker"},
		{"no systemctl", "", []string{"ls -l /run/limpet/agent.sock", "docker ps -a", "docker logs --tail 50"}, "systemctl"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var out bytes.Buffer

			renderUnavailableStatus(terminal.New(&out, nil, true), tc.state)

			got := out.String()
			for _, command := range tc.want {
				if !strings.Contains(got, command) {
					t.Errorf("missing %q in %q", command, got)
				}
			}

			if strings.Contains(got, tc.omit) || strings.Contains(got, "\x1b") {
				t.Errorf("unexpected guidance in %q", got)
			}
		})
	}
}

func TestServiceRecovery(t *testing.T) {
	for _, tc := range []struct {
		properties, state, reason string
	}{
		{"ActiveState=inactive\nLoadState=loaded\n", "inactive", "service is stopped"},
		{"LoadState=loaded\nActiveState=failed\n", "failed", "service failed"},
		{"LoadState=loaded\nActiveState=active", "active", ""},
		{"LoadState=loaded\nActiveState=activating", "activating", ""},
		{"LoadState=not-found\nActiveState=inactive", "", ""},
		{"LoadState=masked\nActiveState=inactive", "masked", ""},
	} {
		t.Run(tc.properties, func(t *testing.T) {
			state := serviceState(tc.properties)
			if state != tc.state {
				t.Fatalf("got state %q, want %q", state, tc.state)
			}

			for _, command := range []string{"limpet status", asRoot("limpet sync")} {
				var out bytes.Buffer
				if command == "limpet status" {
					renderUnavailableStatus(terminal.New(&out, nil, true), state)
				} else {
					renderSyncUnavailable(terminal.New(nil, &out, true), nil, os.ErrNotExist, state)
				}

				got := out.String()

				start := strings.Index(got, asRoot("systemctl start limpet-agent"))
				if tc.reason == "" {
					if start >= 0 {
						t.Errorf("unexpected start advice: %s", got)
					}

					continue
				}

				retry := strings.Index(got, command)

				logs := strings.Index(got, "journalctl -u limpet-agent")
				if !strings.Contains(got, tc.reason) || start < 0 || retry <= start || logs <= retry {
					t.Errorf("incorrect recovery steps: %s", got)
				}
			}
		})
	}
}
