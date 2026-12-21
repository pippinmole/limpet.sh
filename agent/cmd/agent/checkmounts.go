package main

import (
	"io/fs"
	"path"

	"github.com/pippinmole/limpet.sh/agent/internal/target"
	"github.com/pippinmole/limpet.sh/agent/internal/terminal"
)

// checkMounts is `agent check-mounts`: a one-shot report of what the agent
// can see through its mounts, for users and for CI
// (.github/workflows/host-mount.yml). It needs no server or credentials:
//
//	docker compose run --rm limpet-agent check-mounts
//
// It exits 1 when a host unix socket is reachable under the host root (the
// same check as the startup WARN and the host_mount collector), 0
// otherwise. Missing expected paths are reported but don't fail it: which
// ones apply depends on the host (dpkg only on Debian/Ubuntu).
func checkMounts(ui *terminal.Renderer) int {
	ui.Gap(ui.Out)
	defer ui.Gap(ui.Out)

	l := localTarget()

	runVisible := "Not visible"
	if l.RunVisible() {
		runVisible = "Visible"
	}

	ui.Rows(terminal.Row{Label: "Host root", Value: l.HostRoot()}, terminal.Row{Label: "Host /run", Value: runVisible})
	ui.Gap(ui.Out)

	for _, p := range append([]string{"etc/os-release"}, target.ExtraPaths...) {
		if _, err := fs.Stat(l.FS(), p); err != nil {
			ui.Skip("/" + p + " is not visible")
		} else {
			ui.Success("/" + p)
		}
	}

	ui.Gap(ui.Out)

	socks := l.ReachableSockets(dockerSocket())
	if len(socks) == 0 {
		ui.Success("No host sockets are reachable")
		return 0
	}

	ui.Fail(l.SocketWarning(socks))

	for _, s := range socks {
		ui.Detail(path.Join(l.HostRoot(), s))
	}

	return 1
}
