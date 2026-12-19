package main

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/pippinmole/limpet.sh/agent/internal/transport"
)

func TestReadEnrollmentToken(t *testing.T) {
	path := filepath.Join(t.TempDir(), "token")
	if err := os.WriteFile(path, []byte("abc_123-xyz\r\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	if got, err := readToken(path, nil); err != nil || got != "abc_123-xyz" {
		t.Fatalf("file token = %q, %v", got, err)
	}

	for _, input := range []string{"", "abc\n123", "abc\n\n", "abc\r", " abc", "abc ", "abc\t", "abc\x00", "é"} {
		if got, err := readToken("-", strings.NewReader(input)); err == nil || got != "" {
			t.Errorf("accepted invalid input %q", input)
		}
	}

	maxToken := strings.Repeat("a", maxEnrollmentTokenBytes)
	if got, err := readToken("-", strings.NewReader(maxToken+"\r\n")); err != nil || got != maxToken {
		t.Error("rejected token of maximum length")
	}

	longInput := strings.NewReader(maxToken + strings.Repeat("b", 100))
	if got, err := readToken("-", longInput); err == nil || got != "" || longInput.Len() == 0 {
		t.Error("oversized input was accepted or read in full")
	}
}

func TestEnrollWithTokenPersistsAndRefusesReplacement(t *testing.T) {
	calls := 0

	client := testEnrollmentClient(func(w http.ResponseWriter, r *http.Request) {
		calls++

		var req transport.EnrollRequest

		if r.Method != http.MethodPost || r.URL.Path != "/v1/enroll" ||
			json.NewDecoder(r.Body).Decode(&req) != nil || req.EnrollmentToken != "test-token" {
			http.Error(w, "bad enrollment request", http.StatusBadRequest)
			return
		}

		_, _ = io.WriteString(w, `{"agent_id":"agent-1","agent_secret":"test-secret"}`)
	})

	credPath := filepath.Join(t.TempDir(), "data", "credentials.json")

	creds, err := enrollWithToken(client, credPath, "test-token")
	if err != nil || creds != (storedCredentials{ServerURL: client.BaseURL, AgentID: "agent-1", AgentSecret: "test-secret"}) {
		t.Fatalf("enroll = %+v, %v", creds, err)
	}

	t.Setenv("LIMPET_ENROLLMENT_TOKEN", "legacy-token")

	if got, err := loadOrEnroll(client, credPath); err != nil || got != creds {
		t.Errorf("startup did not load the enrolled identity: %v", err)
	}

	if _, err := enrollWithToken(client, credPath, "second-token"); !errors.Is(err, errAlreadyEnrolled) {
		t.Errorf("second enrollment = %v", err)
	}

	if calls != 1 {
		t.Errorf("enrollment requests = %d, want 1", calls)
	}
}

func TestEnrollWithTokenRedactsAPIError(t *testing.T) {
	const token = "test-private-token"

	client := testEnrollmentClient(func(w http.ResponseWriter, _ *http.Request) {
		http.Error(w, "bad token "+token, http.StatusUnauthorized)
	})

	credPath := filepath.Join(t.TempDir(), "credentials.json")
	if _, err := enrollWithToken(client, credPath, token); err == nil || strings.Contains(err.Error(), token) {
		t.Fatal("expected a sanitized enrollment error")
	}

	if _, err := os.Stat(credPath); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("credentials after rejected token: %v", err)
	}
}

func TestEnrollWithTokenProtectsCredentialPath(t *testing.T) {
	dir := t.TempDir()
	badFile := filepath.Join(dir, "corrupt")

	if err := os.WriteFile(badFile, []byte("{"), 0o600); err != nil {
		t.Fatal(err)
	}

	dangling := filepath.Join(dir, "dangling")
	if err := os.Symlink(filepath.Join(dir, "missing"), dangling); err != nil {
		t.Fatal(err)
	}

	// A nil client verifies enrollment returns before making an exchange.
	t.Setenv("LIMPET_ENROLLMENT_TOKEN", "legacy-token")

	for name, path := range map[string]string{
		"corrupt": badFile, "dangling symlink": dangling, "directory": dir, "invalid parent": filepath.Join(badFile, "credentials.json"),
	} {
		t.Run(name, func(t *testing.T) {
			if _, err := loadOrEnroll(nil, path); err == nil || errors.Is(err, os.ErrNotExist) {
				t.Errorf("startup treated unusable credentials as missing: %v", err)
			}

			if _, err := enrollWithToken(nil, path, "new-token"); err == nil || errors.Is(err, os.ErrNotExist) {
				t.Errorf("enrollment treated unusable credentials as missing: %v", err)
			}
		})
	}
}

type enrollmentRoundTripper http.HandlerFunc

func (h enrollmentRoundTripper) RoundTrip(r *http.Request) (*http.Response, error) {
	defer r.Body.Close()

	rec := httptest.NewRecorder()
	h(rec, r)

	return rec.Result(), nil
}

func testEnrollmentClient(h http.HandlerFunc) *transport.Client {
	client := transport.New("https://example.test")
	client.HTTPClient.Transport = enrollmentRoundTripper(h)

	return client
}
