package main

import (
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/pippinmole/limpet.sh/agent/internal/control"
	"github.com/pippinmole/limpet.sh/agent/internal/terminal"
)

// The URL is visible to all local users and written verbatim to a systemd
// EnvironmentFile. Accept only an HTTP(S) origin, never credentials or queries.
func parseServer(raw string) (string, error) {
	invalid := errors.New("expected an API URL like https://api.example.com or http://localhost:8080")
	if len(raw) > 512 || strings.ContainsAny(raw, "<>") || strings.ContainsAny(raw, " \t\r\n\\\"'?#%") {
		return "", invalid
	}

	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Hostname() == "" || u.User != nil ||
		(u.Path != "" && u.Path != "/") || strings.HasSuffix(u.Host, ":") || (strings.Count(u.Host, ":") > 1 && !strings.HasPrefix(u.Host, "[")) {
		return "", invalid
	}

	if port := u.Port(); port != "" {
		n, err := strconv.ParseUint(port, 10, 16)
		if err != nil || n == 0 {
			return "", invalid
		}
	}

	return u.Scheme + "://" + u.Host, nil
}

// Serialize server changes with token exchanges across service restarts.
// The state directory survives replacement of the daemon and its socket.
func lockEnrollment(dir string) (*os.File, error) {
	f, err := os.Open(dir)
	if err != nil {
		return nil, errors.New("cannot open the agent state directory")
	}

	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		f.Close()
		return nil, errors.New("another enrollment or server change is in progress")
	}

	return f, nil
}

func setServer(socketPath, raw string, plain bool, stdout, stderr io.Writer) int {
	ui := terminal.New(stdout, stderr, plain)

	server, err := parseServer(raw)
	if err != nil {
		ui.Error("Invalid API URL", "Use an HTTP or HTTPS origin without credentials, paths or queries.")
		ui.Line(stderr, "  Example  "+ui.Command(asRoot("limpet config set server https://api.example.com")))

		return 2
	}

	if os.Geteuid() != 0 {
		ui.Error("Administrator privileges required", "")
		ui.Line(stderr, "  Run      "+ui.Command(asRoot("limpet config set server "+"'"+server+"'")))

		return 1
	}

	if err := saveServer(socketPath, server); err != nil {
		renderSettingError(ui, serverKey, err)

		return 1
	}

	ui.Success("API URL set to " + server)
	ui.Line(stdout, "  Enroll   "+ui.Command(asRoot("limpet up")))

	return 0
}

func saveServer(socketPath, server string) error {
	if _, err := os.Stat(environmentPath); errors.Is(err, os.ErrNotExist) {
		return errConfigInstallation
	}

	lock, err := lockEnrollment(defaultDataDir)
	if err != nil {
		return err
	}
	defer lock.Close()

	status, err := control.Call(socketPath, "status")
	if err != nil {
		return errConfigDaemon
	}

	if status.State != "unconfigured" && status.State != "unenrolled" {
		return errConfigEnrolled
	}

	if _, err := os.Lstat(filepath.Join(defaultDataDir, "credentials.json")); !errors.Is(err, os.ErrNotExist) {
		return errors.New("cannot change the API URL with saved credentials")
	}

	if status.ServerURL == server {
		return nil
	}

	_, err = updateSetting(environmentPath, serverKey, server, installedService{
		systemctl: agentSystemctl,
		waitReady: func(rollback bool) error {
			return waitForConfig(func(r control.Response) bool { return rollback || r.ServerURL == server })
		},
	})

	return err
}

func checkServer(server string) error {
	client := http.Client{Timeout: 8 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}

	res, err := client.Get(server + "/healthz")
	if err != nil {
		return errors.New("cannot reach the Limpet API. Check the URL and network connection")
	}
	defer res.Body.Close()

	if res.StatusCode != http.StatusOK {
		return fmt.Errorf("API health check returned HTTP %d. Check the API URL", res.StatusCode)
	}

	return nil
}
