package main

import (
	"errors"
	"os"
	"path/filepath"
	"syscall"

	"github.com/pippinmole/limpet.sh/agent/internal/control"
	"github.com/pippinmole/limpet.sh/agent/internal/terminal"
)

const alreadyPaused = "Reporting already paused"

// The daemon waits for an offline write before loading the marker. The CLI
// never waits for a running daemon to release its lifetime lock.
func pauseLock(dir string, offline bool) (*os.File, error) {
	flags := os.O_RDONLY | syscall.O_NOFOLLOW | syscall.O_NONBLOCK
	if !offline {
		flags |= os.O_CREATE
	}

	f, err := os.OpenFile(filepath.Join(dir, ".pause.lock"), flags, 0o600)
	if err != nil {
		return nil, err
	}

	mode := syscall.LOCK_SH
	if offline {
		mode = syscall.LOCK_EX | syscall.LOCK_NB
	}

	if err := syscall.Flock(int(f.Fd()), mode); err != nil {
		f.Close()
		return nil, err
	}

	return f, nil
}

func pauseOffline(dir string, service func() string) control.Response {
	lock, err := pauseLock(dir, true)
	if err != nil {
		return control.Response{Error: "Cannot lock the agent state directory"}
	}
	defer lock.Close()

	if state := service(); state != "inactive" && state != "failed" {
		return control.Response{Error: "Service state changed. Retry limpet down"}
	}

	info, err := os.Lstat(filepath.Join(dir, "credentials.json"))
	if errors.Is(err, os.ErrNotExist) {
		return control.Response{State: "unenrolled", Error: "Run limpet up to enroll this host"}
	}

	if err != nil || !info.Mode().IsRegular() {
		return control.Response{Error: "Cannot verify local enrollment"}
	}

	paused, err := loadPaused(dir)
	if err != nil {
		return control.Response{Error: "Cannot read pause state"}
	}

	if paused {
		return control.Response{State: alreadyPaused}
	}

	if err := savePaused(dir, true); err != nil {
		return control.Response{Error: "cannot persist pause state"}
	}

	return control.Response{State: "Reporting paused"}
}

func runDown(socket string, ui *terminal.Renderer, jsonMode bool) int {
	result := control.Response{Error: "root required"}

	var (
		state    string
		progress *terminal.Progress
	)

	if os.Geteuid() == 0 {
		if !ui.Plain {
			progress = ui.Step("Pausing reporting")
		}

		var err error

		result, err = control.Call(socket, "down")
		if err != nil {
			state = localServiceState()

			result = control.Response{Error: "daemon unavailable"}
			if socket == control.SocketPath && (state == "inactive" || state == "failed") && (errors.Is(err, os.ErrNotExist) || errors.Is(err, syscall.ECONNREFUSED)) {
				result = pauseOffline(defaultDataDir, localServiceState)
			}
		}
	}

	if jsonMode {
		if result.State == alreadyPaused {
			result.State = "Reporting paused"
		}

		return finishOperation(ui, "down", operationOptions{}, true, result, nil, "")
	}

	progress.Cancel()

	return renderDown(ui, result, state)
}

func renderDown(ui *terminal.Renderer, r control.Response, state string) int {
	if r.Error != "" || r.State == "" {
		title := r.Error
		action := asRoot("limpet down")
		label := "Retry"

		switch {
		case r.State == "unenrolled" || r.State == "unconfigured":
			title, label, action = "Host not enrolled", "Enroll", asRoot("limpet up")
		case r.Error == "root required":
			title, label = "Administrator privileges required", "Run"
		case r.Error == "daemon unavailable":
			title, label, action = "Could not confirm reporting is paused", "Check", "limpet status"
		case r.Error == "cannot persist pause state":
			title, label, action = "Could not save pause state", "Storage", "df -h "+defaultDataDir
		case title == "":
			title = "Could not confirm reporting is paused"
		}

		ui.Error(title, "")
		ui.Line(ui.Err, "  "+label+"    "+ui.Command(action))

		if state != "" {
			renderServiceChecks(ui, ui.Err)
		}

		return 1
	}

	if r.State == alreadyPaused {
		statusHeadline(ui, "209", alreadyPaused, "")
	} else {
		ui.Success(r.State)
		ui.Line(ui.Out, "  This host remains enrolled. The pause persists across restarts.")
	}

	if state == "inactive" || state == "failed" {
		ui.Line(ui.Out, "  The service is stopped. To resume, start it first.")
		ui.Line(ui.Out, "  Start     "+ui.Command(asRoot("systemctl start limpet-agent")))
	}

	ui.Line(ui.Out, "  Resume    "+ui.Command(asRoot("limpet up")))

	return 0
}
