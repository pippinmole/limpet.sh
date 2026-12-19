package main

import (
	"errors"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/pippinmole/limpet.sh/agent/internal/terminal"
)

func TestParseInterval(t *testing.T) {
	for value, want := range map[string]time.Duration{
		"1s": time.Second, "1000ms": time.Second, "1m30s": 90 * time.Second, "168h": 7 * 24 * time.Hour,
	} {
		got, err := parseInterval(value)
		if err != nil || got != want {
			t.Errorf("parseInterval(%q) = %v, %v, want %v", value, got, err, want)
		}
	}

	for _, value := range []string{"", "0s", "-1s", "999ms", "1.1s", "168h1s", "90", "1s\nOTHER=value"} {
		if _, err := parseInterval(value); err == nil {
			t.Errorf("parseInterval(%q) accepted an invalid interval", value)
		}
	}
}

func TestWithInterval(t *testing.T) {
	t.Run("replace assignments only", func(t *testing.T) {
		before := "# LIMPET_INTERVAL=1s\r\nOTHER='start\r\nLIMPET_INTERVAL=2s\r\nend'\r\n" +
			"MORE=start\\\nLIMPET_INTERVAL=3s\n  LIMPET_INTERVAL = '4s'\r\nLIMPET_INTERVAL=5s"

		want := "# LIMPET_INTERVAL=1s\r\nOTHER='start\r\nLIMPET_INTERVAL=2s\r\nend'\r\n" +
			"MORE=start\\\nLIMPET_INTERVAL=3s\nLIMPET_INTERVAL=30m\r\nLIMPET_INTERVAL=30m"
		if got := withSetting(before, intervalKey, "30m"); got != want {
			t.Errorf("updated environment = %q, want %q", got, want)
		}
	})

	t.Run("append after unterminated line", func(t *testing.T) {
		if got := withSetting("OTHER=value", intervalKey, "30m"); got != "OTHER=value\nLIMPET_INTERVAL=30m\n" {
			t.Errorf("updated environment = %q", got)
		}
	})
}

func TestUpdateInterval(t *testing.T) {
	const (
		before = "# Keep\nLIMPET_INTERVAL=15m\nOTHER=value\n"
		after  = "# Keep\nLIMPET_INTERVAL=30m\nOTHER=value\n"
	)

	for _, test := range []struct {
		name        string
		state       string
		restartFail bool
		startupFail bool
		restarts    int
	}{
		{name: "inactive", state: "inactive"},
		{name: "paused agent with active service", state: "active", restarts: 1},
		{name: "rollback after restart error", state: "active", restartFail: true, restarts: 2},
		{name: "rollback after failed startup", state: "active", startupFail: true, restarts: 2},
	} {
		t.Run(test.name, func(t *testing.T) {
			dir := t.TempDir()
			envPath := filepath.Join(dir, "agent.env")

			marker := filepath.Join(dir, pauseMarker)
			if err := os.WriteFile(marker, nil, 0o600); err != nil {
				t.Fatal(err)
			}

			if err := os.WriteFile(envPath, []byte(before), 0o600); err != nil {
				t.Fatal(err)
			}

			restarts := 0
			service := installedService{
				systemctl: func(args ...string) (string, error) {
					if slices.Equal(args, []string{"show", "--property=ActiveState", "--value", "limpet-agent"}) {
						return test.state, nil
					}

					if !slices.Equal(args, []string{"restart", "limpet-agent"}) {
						t.Fatalf("unexpected systemctl arguments %v", args)
					}

					restarts++
					if restarts == 1 && test.restartFail {
						return "", errors.New("restart failed")
					}

					return "", nil
				},
				waitReady: func(rollback bool) error {
					wantContent := after
					if restarts == 2 {
						wantContent = before
					}

					if rollback != (restarts == 2) {
						t.Errorf("unexpected rollback flag %v", rollback)
					}

					checkIntervalEnv(t, envPath, wantContent)

					if paused, err := loadPaused(dir); err != nil || !paused {
						t.Errorf("pause state = %v, %v, want paused", paused, err)
					}

					if restarts == 1 && test.startupFail {
						return errors.New("startup failed")
					}

					return nil
				},
			}

			active, err := updateSetting(envPath, intervalKey, "30m", service)
			if active != (test.state == "active" && !test.restartFail && !test.startupFail) {
				t.Errorf("unexpected active result %v", active)
			}

			if test.startupFail || test.restartFail {
				if err == nil || !strings.Contains(err.Error(), "previous configuration restored") {
					t.Errorf("updateInterval error = %v, want rollback confirmation", err)
				}

				checkIntervalEnv(t, envPath, before)
			} else {
				if err != nil {
					t.Fatal(err)
				}

				checkIntervalEnv(t, envPath, after)
			}

			if restarts != test.restarts {
				t.Errorf("restarts = %d, want %d", restarts, test.restarts)
			}
		})
	}
}

func checkIntervalEnv(t *testing.T, path, want string) {
	t.Helper()

	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}

	if string(data) != want {
		t.Errorf("environment file = %q, want %q", data, want)
	}

	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}

	if got := info.Mode().Perm(); got != 0o600 {
		t.Errorf("environment file mode = %o, want 640", got)
	}
}

func TestSetConfigRejectsInvalidArguments(t *testing.T) {
	for _, args := range [][]string{{"server", "30m"}, {"interval", "1ms"}, {"interval", "1m", "extra"}} {
		if got := dispatch(append([]string{"config", "set"}, args...), io.Discard, io.Discard); got != 2 {
			t.Errorf("config set %q = %d, want 2", args, got)
		}
	}
}

func TestSettingGuidance(t *testing.T) {
	for _, tc := range []struct{ key, value, want string }{
		{"interval", "1ms", "limpet config set interval 30m"},
		{"server", "https://user:secret@example.com", "limpet config set server https://api.example.com"},
	} {
		var stderr strings.Builder

		code := dispatch([]string{"--plain", "config", "set", tc.key, tc.value}, io.Discard, &stderr)
		if code != 2 || !strings.Contains(stderr.String(), tc.want) || strings.Contains(stderr.String(), "secret") {
			t.Errorf("%s rejected with %d, %q", tc.key, code, stderr.String())
		}
	}

	for _, tc := range []struct {
		key  string
		err  error
		want string
	}{
		{intervalKey, errConfigInstallation, intervalKey},
		{serverKey, errConfigInstallation, serverKey},
		{serverKey, errConfigEnrolled, "limpet logout"},
		{intervalKey, errors.New("restart failed"), "journalctl -u limpet-agent"},
	} {
		var stderr strings.Builder

		renderSettingError(terminal.New(io.Discard, &stderr, true), tc.key, tc.err)

		if !strings.Contains(stderr.String(), tc.want) {
			t.Errorf("expected %q in %q", tc.want, stderr.String())
		}
	}
}

func TestIntervalConfirmation(t *testing.T) {
	for active, want := range map[bool]string{true: "limpet config show", false: "systemctl start limpet-agent"} {
		var out strings.Builder

		renderIntervalSaved(terminal.New(&out, io.Discard, true), "30m", active)

		if !strings.Contains(out.String(), "30m") || !strings.Contains(out.String(), want) {
			t.Errorf("active=%v: unexpected confirmation %q", active, out.String())
		}
	}
}
