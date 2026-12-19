package main

import (
	"bytes"
	"encoding/json"
	"io"
	"net"
	"os"
	"path/filepath"
	"testing"
	"time"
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
