package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/pippinmole/limpet.sh/agent/internal/control"
	"github.com/pippinmole/limpet.sh/agent/internal/terminal"
)

const (
	intervalKey     = "LIMPET_INTERVAL"
	serverKey       = "LIMPET_SERVER_URL"
	environmentPath = "/etc/limpet-agent/agent.env"
)

func parseInterval(value string) (time.Duration, error) {
	interval, err := time.ParseDuration(value)
	if err != nil || interval < time.Second || interval > 7*24*time.Hour || interval%time.Second != 0 {
		return 0, errors.New("interval must be a whole number of seconds from 1s through 168h")
	}

	return interval, nil
}

func setInterval(value string, plain bool, stdout, stderr io.Writer) int {
	renderer := terminal.New(stdout, stderr, plain)

	renderer.Gap(stderr)
	defer renderer.Gap(stderr)

	interval, err := parseInterval(value)
	if err != nil {
		renderer.Error(fmt.Sprintf("Invalid interval %q", value), "Use a whole number of seconds from 1s to 168h, such as 30m.", "sudo limpet config set interval 30m")
		return 2
	}

	if os.Geteuid() != 0 {
		renderer.Error(rootRequired, "", "sudo limpet config set interval "+value)
		return 1
	}

	err = updateSetting(environmentPath, intervalKey, value, installedService{
		systemctl: agentSystemctl,
		waitReady: func(rollback bool) error {
			return waitForConfig(func(r control.Response) bool { return rollback || r.IntervalSeconds == int(interval/time.Second) })
		},
	})
	if err != nil {
		_, command := daemonCheck()
		renderer.Error(err.Error(), "", command)

		return 1
	}

	renderer.Success("Interval set to " + renderer.Duration(interval))

	return 0
}

type installedService struct {
	systemctl func(args ...string) (string, error)
	waitReady func(rollback bool) error
}

func updateSetting(path, key, value string, service installedService) error {
	dir, err := os.Open(filepath.Dir(path))
	if err != nil {
		return err
	}
	defer dir.Close()

	// Lock the directory inode, which remains stable across file replacements.
	if err := syscall.Flock(int(dir.Fd()), syscall.LOCK_EX); err != nil {
		return fmt.Errorf("lock agent configuration: %w", err)
	}

	info, err := os.Lstat(path)
	if err != nil {
		return err
	}

	if !info.Mode().IsRegular() {
		return errors.New("agent environment file must be a regular file")
	}

	before, err := os.ReadFile(path)
	if err != nil {
		return err
	}

	state, err := service.systemctl("show", "--property=ActiveState", "--value", "limpet-agent")
	if err != nil {
		return fmt.Errorf("read limpet-agent service state: %w", err)
	}

	switch state {
	case "active", "inactive", "failed":
	default:
		return errors.New("limpet-agent service is changing state")
	}

	if err := replaceAgentEnvironment(path, withSetting(string(before), key, value), info); err != nil {
		return fmt.Errorf("save agent environment: %w", err)
	}

	if state != "active" {
		return nil
	}

	if err := service.restart(false); err != nil {
		if restoreErr := replaceAgentEnvironment(path, string(before), info); restoreErr != nil {
			return errors.Join(err, fmt.Errorf("restore agent environment: %w", restoreErr))
		}

		if restartErr := service.restart(true); restartErr != nil {
			return errors.Join(err, fmt.Errorf("previous configuration restored but recovery failed: %w", restartErr))
		}

		return fmt.Errorf("previous configuration restored: %w", err)
	}

	return nil
}

func (s installedService) restart(rollback bool) error {
	if _, err := s.systemctl("restart", "limpet-agent"); err != nil {
		return fmt.Errorf("restart limpet-agent: %w", err)
	}

	return s.waitReady(rollback)
}

func agentSystemctl(args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()

	out, err := exec.CommandContext(ctx, "/usr/bin/systemctl", args...).Output()

	return strings.TrimSpace(string(out)), err
}

func waitForConfig(matches func(control.Response) bool) error {
	for deadline := time.Now().Add(15 * time.Second); time.Now().Before(deadline); {
		response, err := control.Call(control.SocketPath, "config")
		if err == nil && response.IntervalSeconds > 0 && matches(response) {
			return nil
		}

		time.Sleep(200 * time.Millisecond)
	}

	return errors.New("limpet-agent did not report the expected settings after restart")
}

func replaceAgentEnvironment(path, content string, info os.FileInfo) error {
	file, err := os.CreateTemp(filepath.Dir(path), ".agent.env.*")
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	defer file.Close()

	owner := info.Sys().(*syscall.Stat_t)
	if err := file.Chown(int(owner.Uid), int(owner.Gid)); err != nil {
		return err
	}

	if err := file.Chmod(info.Mode()); err != nil {
		return err
	}

	if _, err := file.WriteString(content); err != nil {
		return err
	}

	if err := file.Sync(); err != nil {
		return err
	}

	if err := file.Close(); err != nil {
		return err
	}

	return os.Rename(file.Name(), path)
}

func withSetting(content, setting, value string) string {
	var (
		updated  strings.Builder
		replaced bool
	)

	for record := range environmentRecords(content) {
		key, _, _ := strings.Cut(record, "=")
		if strings.TrimSpace(key) != setting {
			updated.WriteString(record)
			continue
		}

		replaced = true

		updated.WriteString(setting + "=" + value)

		if strings.HasSuffix(record, "\r\n") {
			updated.WriteString("\r\n")
		} else if strings.HasSuffix(record, "\n") {
			updated.WriteByte('\n')
		}
	}

	if !replaced {
		if content != "" && !strings.HasSuffix(content, "\n") {
			updated.WriteByte('\n')
		}

		updated.WriteString(setting + "=" + value + "\n")
	}

	return updated.String()
}

// environmentRecords groups systemd EnvironmentFile assignments across quoted
// newlines and backslash continuations.
func environmentRecords(content string) func(func(string) bool) {
	return func(yield func(string) bool) {
		for content != "" {
			line, _, _ := strings.Cut(content, "\n")
			_, value, assignment := strings.Cut(line, "=")
			trimmed := strings.TrimLeft(line, " \t\r")

			end := len(line)
			if assignment && !strings.HasPrefix(trimmed, "#") && !strings.HasPrefix(trimmed, ";") {
				start := len(line) - len(value)
				for start < end && (line[start] == ' ' || line[start] == '\t' || line[start] == '\r') {
					start++
				}

				end = environmentRecordEnd(content, start)
			}

			if end < len(content) {
				end++
			}

			if !yield(content[:end]) {
				return
			}

			content = content[end:]
		}
	}
}

func environmentRecordEnd(content string, start int) int {
	var quote byte
	if start < len(content) && (content[start] == '\'' || content[start] == '"') {
		quote = content[start]
		start++
	}

	for i := start; i < len(content); i++ {
		switch {
		case content[i] == '\\' && quote != '\'' && i+1 < len(content):
			i++
			if content[i] == '\r' && i+1 < len(content) && content[i+1] == '\n' {
				i++
			}
		case content[i] == quote:
			quote = 0
		case content[i] == '\n' && quote == 0:
			return i
		}
	}

	return len(content)
}
