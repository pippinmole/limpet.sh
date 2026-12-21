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

func TestOperationResults(t *testing.T) {
	for _, tc := range []struct{ op, state, want string }{
		{
			"sync", "Collected 1 package, 2 users. Reboot required. 2 collectors failed. Report sent",
			"[ok] Report sent\n  1 package, 2 users\n[!] This host needs a reboot\n[!] 2 collectors failed\n",
		},
		{"down", "Reporting paused", "[ok] Reporting paused. It stays paused across restarts.\nResume reporting:\n  $ sudo limpet up\n"},
		{"up", "Reporting resumed", "[ok] Reporting resumed\n"},
		{
			"logout", logoutComplete,
			"[ok] Credentials revoked\n[ok] Local credentials cleared\n" +
				"To reconnect, create a token in the dashboard (Limpets > Install a limpet), then:\n  $ sudo limpet up\n",
		},
		{
			"logout", "Logged out locally. The credential may still work. Revoke this agent in the dashboard.",
			"[ok] Logged out locally\n[!] The credential may still work. Revoke this agent in the dashboard.\n" +
				"To reconnect, create a token in the dashboard (Limpets > Install a limpet), then:\n  $ sudo limpet up\n",
		},
	} {
		var out bytes.Buffer

		showResult("/nonexistent", tc.op, tc.state, &terminal.Renderer{Out: &out, Err: &out, Plain: true})

		if out.String() != tc.want {
			t.Errorf("%s: got %q, want %q", tc.op, out.String(), tc.want)
		}
	}
}

func TestShowError(t *testing.T) {
	for _, tc := range []struct{ message, hint, want string }{
		{"invalid enrollment token", "", "x Invalid enrollment token\n"},
		{"agent is paused. Run sudo limpet up", "", "x Agent is paused\n  Run sudo limpet up.\n"},
		{"Last upload failed", "Run sudo limpet sync to retry.", "x Last upload failed\n  Run sudo limpet sync to retry.\n"},
		{
			"enrollment failed. Check token, server and local storage", loginHint,
			"x Enrollment failed\n  Check token, server and local storage.\n" +
				"Create a new token in the dashboard: Limpets > Install a limpet\nThen run sudo limpet up\n",
		},
	} {
		var out bytes.Buffer

		showError(&terminal.Renderer{Out: &out, Err: &out, Plain: true}, tc.message, tc.hint)

		if out.String() != tc.want {
			t.Errorf("%s: got %q, want %q", tc.message, out.String(), tc.want)
		}
	}
}
