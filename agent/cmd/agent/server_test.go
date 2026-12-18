package main

import (
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"github.com/pippinmole/limpet.sh/agent/internal/control"
	"github.com/pippinmole/limpet.sh/agent/internal/terminal"
	"github.com/pippinmole/limpet.sh/agent/internal/transport"
)

func TestServerOrigin(t *testing.T) {
	for _, origin := range []string{"https://api.example.org", "http://localhost:8080", "http://[::1]:8000"} {
		if got, err := parseServer(origin + "/"); err != nil || got != origin {
			t.Errorf("parseServer(%q) = %q, %v", origin, got, err)
		}
	}

	for _, bad := range []string{"", "https://", "example.org", "ftp://example.org", "https://user:secret@example.org", "https://example.org/path", "https://example.org?secret", "https://example.org#secret", "https://example.org:0", "https://example.org:65536", "https://example.org\nOTHER=secret", "https://example.org\\", "https://example.org:80:90"} {
		if _, err := parseServer(bad); err == nil || strings.Contains(err.Error(), "secret") {
			t.Errorf("unsafe or invalid URL accepted or disclosed: %q", bad)
		}
	}
}

func TestServerBinding(t *testing.T) {
	path := filepath.Join(t.TempDir(), "credentials.json")

	creds := storedCredentials{AgentID: "agent", AgentSecret: "secret"}
	if err := bindServer(path, "https://first.example", &creds); err != nil {
		t.Fatal(err)
	}

	saved, ok := loadCredentials(path)
	if !ok || saved.ServerURL != "https://first.example" {
		t.Fatal("legacy credentials were not pinned")
	}

	if err := bindServer(path, "https://second.example", &saved); err == nil {
		t.Fatal("credentials reused across servers")
	}

	if got, _ := loadCredentials(path); got != creds {
		t.Fatal("credentials changed after rejection")
	}
}

func TestServerChangeExcludesEnrollment(t *testing.T) {
	dir := t.TempDir()

	lock, err := lockEnrollment(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer lock.Close()

	if second, err := lockEnrollment(dir); err == nil {
		second.Close()
		t.Fatal("overlapping enrollment allowed")
	}
}

func TestServerProbeAndEnrollmentRejectRedirects(t *testing.T) {
	target := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { t.Error("redirect followed") }))
	defer target.Close()

	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/healthz" && r.Method == http.MethodGet {
			w.WriteHeader(http.StatusOK)
			return
		}

		http.Redirect(w, r, target.URL, http.StatusTemporaryRedirect)
	}))
	defer api.Close()

	if err := checkServer(api.URL); err != nil {
		t.Fatal(err)
	}

	if err := checkServer(api.URL + "/redirect"); err == nil {
		t.Error("health probe accepted redirect")
	}

	if _, err := transport.New(api.URL).Enroll(transport.EnrollRequest{EnrollmentToken: "token"}); err == nil {
		t.Error("enrollment accepted redirect")
	}
}

func TestUpServerGuards(t *testing.T) {
	for _, tc := range []struct{ state, server, want string }{
		{"unconfigured", "", "--server"},
		{"unconfigured", "https://api.example", "--token-file"},
		{"unenrolled", "https://user:secret@example.org", "expected an API URL"},
		{"reporting", "https://other.example", "logout"},
		{"paused", "https://other.example", "logout"},
	} {
		path := statusTestSocket(t)

		status := control.Response{State: tc.state}
		if tc.state != "unconfigured" {
			status.ServerURL = "https://api.example"
		}

		serveStatusOnce(t, path, status)

		var progress *terminal.Progress

		result := runUp(path, operationOptions{server: tc.server}, terminal.New(io.Discard, io.Discard, true), true, &progress)
		if !strings.Contains(result.Error, tc.want) || strings.Contains(result.Error, "secret") {
			t.Errorf("state %s: unexpected error %q", tc.state, result.Error)
		}
	}
}
