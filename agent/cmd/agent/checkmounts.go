package main

import (
	"fmt"
	"io/fs"
	"os"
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
	local := localTarget()
	root := terminal.Clean(local.HostRoot())
	sockets := local.ReachableSockets(dockerSocket())
	info, err := os.Stat(local.HostRoot())

	switch {
	case len(sockets) > 0:
		statusHeadline(ui, "203", "Host sockets exposed", root)
	case err != nil || !info.IsDir():
		statusHeadline(ui, "209", "Host root unavailable", root)
		ui.Line(ui.Out, "  Check the host bind mount and LIMPET_HOST_ROOT.")
	case local.BareMetal():
		statusHeadline(ui, "6", "Local filesystem", root)
		ui.Line(ui.Out, "  Socket isolation only applies to container mounts.")
	default:
		statusHeadline(ui, "42", "No host sockets detected", root)
	}

	run := "hidden"
	if local.RunVisible() {
		run = "visible"
	}

	ui.Line(ui.Out, fmt.Sprintf("  %-22s %s", "/run", run))

	missing := false

	for _, p := range append([]string{"etc/os-release"}, target.ExtraPaths...) {
		state := "visible"
		if _, err := fs.Stat(local.FS(), p); err != nil {
			state = "unavailable"
			missing = true
		}

		ui.Line(ui.Out, fmt.Sprintf("  %-22s %s", "/"+p, state))
	}

	if missing {
		ui.Line(ui.Out, "  Some paths depend on the host OS and installed packages.")
	}

	if len(sockets) == 0 {
		return 0
	}

	for _, s := range sockets {
		ui.Line(ui.Out, "  Reachable    "+terminal.Clean(path.Join(local.HostRoot(), s)))
	}

	ui.Warn(terminal.Clean(local.SocketWarning(sockets)))
	ui.Line(ui.Out, "  After updating the mounts, recreate the container and rerun "+ui.Command("limpet check-mounts")+".")

	return 1
}
