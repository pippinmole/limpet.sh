package main

import (
	"bytes"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/pippinmole/limpet.sh/agent/internal/control"
	"github.com/pippinmole/limpet.sh/agent/internal/terminal"
	"github.com/pippinmole/limpet.sh/agent/internal/transport"
)

func TestLogout(t *testing.T) {
	for _, tc := range []struct {
		name   string
		status int
		local  bool
	}{
		{"success", 204, false}, {"local", 0, true}, {"rejected", 401, false}, {"older server", 404, false}, {"unconfirmed", 200, false}, {"unavailable", 503, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dir := t.TempDir()
			path := filepath.Join(dir, "credentials.json")

			creds := storedCredentials{AgentID: "agent", AgentSecret: "secret"}
			if err := saveCredentials(path, creds); err != nil {
				t.Fatal(err)
			}

			if err := savePaused(dir, true); err != nil {
				t.Fatal(err)
			}

			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if tc.local || r.Method != http.MethodPost || r.URL.Path != "/v1/agent/logout" || r.Header.Get("X-Agent-ID") != "agent" || r.Header.Get("Authorization") != "Bearer secret" {
					t.Error("unexpected logout request")
					return
				}

				w.WriteHeader(tc.status)
			}))
			defer server.Close()

			result := logout(transport.New(server.URL), path, creds, tc.local)

			paused, err := loadPaused(dir)
			if err != nil {
				t.Fatal(err)
			}

			if tc.local || tc.status == 204 {
				if _, err := os.Stat(path); !errors.Is(err, os.ErrNotExist) || paused || result.Error != "" {
					t.Fatalf("logout: %+v, paused=%v err=%v", result, paused, err)
				}
			} else if saved, ok := loadCredentials(path); !ok || saved != creds || !paused || result.Error == "" {
				t.Fatalf("expected retained credentials and pause marker: %+v", result)
			}
		})
	}
}

func TestLogoutCommands(t *testing.T) {
	for _, args := range [][]string{{"logout", "--help"}, {"up", "--help"}, {"rotate"}} {
		var out, errs bytes.Buffer

		code := dispatch(args, &out, &errs)
		switch args[0] {
		case "logout":
			if code != 0 || !strings.Contains(out.String(), "--local-only") || !strings.Contains(out.String(), "--yes") {
				t.Fatal(out.String())
			}
		case "up":
			if code != 0 || !strings.Contains(out.String(), "--force-reauth") {
				t.Fatal(out.String())
			}
		case "rotate":
			if code == 0 {
				t.Fatal("manual rotation still supported")
			}
		}
	}

	renderer := terminal.New(nil, nil, true)
	if confirmLogout(operationOptions{}, true, renderer) == nil || confirmLogout(operationOptions{tokenFile: "-"}, false, renderer) == nil {
		t.Fatal("noninteractive logout did not require confirmation")
	}
}

func TestLogoutOutput(t *testing.T) {
	for _, tc := range []struct {
		name   string
		local  bool
		result control.Response
		want   []string
	}{
		{"already", false, control.Response{State: "Already logged out"}, []string{"Already logged out", "no local credentials"}},
		{"full", false, control.Response{State: logoutComplete}, []string{"Logged out", "Credentials revoked and cleared", "Install a limpet", asRoot("limpet up")}},
		{"local", true, control.Response{State: "Logged out locally"}, []string{"Logged out locally", "may still work", "dashboard", asRoot("limpet up")}},
		{"revocation", false, control.Response{Error: logoutUnconfirmed}, []string{"credentials retained", "limpet logout --local-only"}},
		{"cleanup", false, control.Response{Error: logoutCleanupError}, []string{"storage", "limpet logout --local-only"}},
		{"permissions", true, control.Response{Error: "root required"}, []string{"limpet logout --local-only"}},
		{"unenrolled", false, control.Response{State: "unenrolled", Error: "Run limpet up"}, []string{"Host not enrolled"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			for _, plain := range []bool{true, false} {
				var out, errs bytes.Buffer

				ui := &terminal.Renderer{Out: &out, Err: &errs, Plain: plain}
				code := finishOperation(ui, "logout", operationOptions{localOnly: tc.local}, false, tc.result, nil, "")

				got, other := out.String(), errs.String()
				if tc.result.Error != "" {
					got, other = other, got
				}

				if (code == 0) != (tc.result.Error == "") || other != "" || strings.Contains(got, "\x1b") == plain || (tc.local && strings.Contains(got, "Credentials revoked")) {
					t.Fatalf("code %d, stdout %q, stderr %q", code, out.String(), errs.String())
				}

				for _, part := range tc.want {
					if !strings.Contains(got, part) {
						t.Fatalf("missing %q in %q", part, got)
					}
				}
			}
		})
	}
}
