package main

import (
	"bytes"
	"encoding/json"
	"io"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/pippinmole/limpet.sh/agent/internal/control"
	"github.com/pippinmole/limpet.sh/agent/internal/terminal"
)

func TestShowConfigRedaction(t *testing.T) {
	for _, test := range []struct {
		name     string
		args     []string
		response string
		want     string
	}{
		{
			name:     "plain",
			args:     []string{"--plain"},
			response: `"server_url":"https://api.example.org","docker":true,`,
			want:     "  API URL           https://api.example.org\n  Interval          15m0s\n  Docker collection enabled\n",
		},
		{
			name:     "json",
			response: `"server_url":"https://api.example.org",`,
			args:     []string{"--json"},
			want:     "{\"server_url\":\"https://api.example.org\",\"interval_seconds\":900,\"docker\":false}\n",
		},
	} {
		t.Run(test.name, func(t *testing.T) {
			dir, err := os.MkdirTemp("/tmp", "limpet-config-") //nolint:usetesting // Keep the Unix socket path below the macOS limit.
			if err != nil {
				t.Fatal(err)
			}

			t.Cleanup(func() { os.RemoveAll(dir) })

			path := filepath.Join(dir, "control.sock")

			listener, err := net.ListenUnix("unix", &net.UnixAddr{Name: path, Net: "unix"})
			if err != nil {
				t.Fatal(err)
			}
			defer listener.Close()

			_ = listener.SetDeadline(time.Now().Add(3 * time.Second))
			request := make(chan string, 1)

			go func() {
				conn, err := listener.Accept()
				if err != nil {
					request <- ""
					return
				}
				defer conn.Close()

				_ = conn.SetDeadline(time.Now().Add(3 * time.Second))

				var req struct {
					Operation string `json:"operation"`
				}

				_ = json.NewDecoder(conn).Decode(&req)
				request <- req.Operation

				_, _ = io.WriteString(conn, `{`+test.response+`"interval_seconds":900, "state":"agent-123", "error":"https://private.example/path", "token":"secret", "ssh_key":"/root/private-key"}`)
			}()

			var stdout, stderr bytes.Buffer
			if status := dispatchAt(path, append([]string{"config", "show"}, test.args...), &stdout, &stderr); status != 0 {
				t.Fatalf("status = %d, stderr = %q", status, stderr.String())
			}

			if got := <-request; got != "config" {
				t.Fatalf("operation = %q, want config", got)
			}

			if got := stdout.String(); got != test.want || stderr.Len() != 0 {
				t.Fatalf("stdout = %q, want %q, stderr = %q", got, test.want, stderr.String())
			}
		})
	}
}

func TestActiveConfig(t *testing.T) {
	for _, test := range []struct {
		server string
		want   string
	}{
		{"", "limpet up"},
		{"https://api.example.org", "limpet config set --help"},
	} {
		var out bytes.Buffer

		ui := &terminal.Renderer{Out: &out, Err: io.Discard}
		renderConfig(ui, control.Response{ServerURL: test.server, IntervalSeconds: 900})

		for _, want := range []string{"Active configuration", "15m", "disabled", test.want} {
			if !strings.Contains(out.String(), want) {
				t.Errorf("missing %q in %q", want, out.String())
			}
		}
	}
}

func TestConfigUnavailable(t *testing.T) {
	for _, test := range []struct {
		state string
		want  []string
	}{
		{"inactive", []string{"systemctl start limpet-agent", "limpet config show", "journalctl"}},
		{"active", []string{"systemctl status limpet-agent", "journalctl"}},
		{"", []string{"Linux host", "Docker"}},
	} {
		var stderr bytes.Buffer
		renderConfigUnavailable(terminal.New(io.Discard, &stderr, true), test.state)

		for _, want := range test.want {
			if !strings.Contains(stderr.String(), want) {
				t.Errorf("missing %q in %q", want, stderr.String())
			}
		}
	}
}

func TestConfigUnavailableJSON(t *testing.T) {
	var out, stderr bytes.Buffer
	if code := showConfig(filepath.Join(t.TempDir(), "missing"), false, true, &out, &stderr); code != 1 || out.String() != "{\"error\":\"daemon unavailable\"}\n" || stderr.Len() != 0 {
		t.Fatalf("exit %d, stdout %q, stderr %q", code, out.String(), stderr.String())
	}
}
