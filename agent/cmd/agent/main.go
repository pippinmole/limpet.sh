// Command agent is the upkeep host agent: a small, read-only,
// outbound-only fact collector. It never accepts inbound connections and
// never executes commands on behalf of the server.
package main

import (
	"context"
	"errors"
	"log"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"time"

	"github.com/pippinmole/upkeep.sh/agent/internal/collector"
	"github.com/pippinmole/upkeep.sh/agent/internal/dockerapi"
	"github.com/pippinmole/upkeep.sh/agent/internal/snapshot"
	"github.com/pippinmole/upkeep.sh/agent/internal/target"
	"github.com/pippinmole/upkeep.sh/agent/internal/transport"
)

// version is the agent build version, set at build time with
// -ldflags "-X main.version=...".
var version = "dev"

// platform is the agent binary's GOOS/GOARCH.
func platform() string { return runtime.GOOS + "/" + runtime.GOARCH }

func envOr(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}

	return fallback
}

func main() {
	if len(os.Args) > 1 && os.Args[1] == "check-mounts" {
		os.Exit(checkMounts(os.Stdout))
	}

	serverURL := envOr("SW_SERVER_URL", "")
	if serverURL == "" {
		log.Fatal("SW_SERVER_URL is required")
	}
	// Before anything else, so it shows even if enrollment then fails.
	local := localTarget()
	warnReachableSockets(local, dockerSocket())

	dataDir := resolveDataDir()
	interval := 15 * time.Minute

	if v := os.Getenv("SW_INTERVAL"); v != "" {
		if d, err := time.ParseDuration(v); err == nil {
			interval = d
		}
	}

	client := transport.New(serverURL)
	credPath := filepath.Join(dataDir, "credentials.json")

	creds, err := loadOrEnroll(client, credPath)
	if err != nil {
		log.Fatalf("enrollment failed: %v", err)
	}

	collect := snapshot.New()
	collect.Agent = &collector.Agent{Version: version, Platform: platform(), IntervalSeconds: int(interval.Seconds())}
	// Docker collection is opt-in: it runs only if the engine socket is
	// mounted at this path (docs/decisions/docker-collection.md).
	collect.DockerSocket = dockerSocket()
	// Remote targets never touch the socket: Collect already skips Docker
	// for any non-local target before looking at the path, and their
	// collector has no socket configured at all.
	remoteCollect := *collect
	remoteCollect.DockerSocket = ""
	remoteCollect.OpenDocker = nil

	// Remote targets (hosts added in the dashboard, read over SFTP) need
	// the agent's SSH key. Without one the agent still collects its own
	// machine.
	var remote *remoteRunner

	keyPath, keyFromEnv := os.LookupEnv("SW_SSH_KEY_FILE")
	if !keyFromEnv {
		keyPath = filepath.Join(dataDir, "ssh", "id_ed25519")
	}

	if signer, err := loadOrCreateSSHKey(keyPath, !keyFromEnv); err != nil {
		log.Printf("remote targets disabled: ssh key %s: %v", keyPath, err)
	} else {
		remote = newRemoteRunner(client, signer, &remoteCollect, interval)
		log.Printf("ssh public key for remote targets: %s", remote.pubLine)
	}

	ctx := context.Background()

	var (
		nextLocal time.Time
		retry     retryState
	)

	for {
		now := time.Now()
		rotate := false

		if !now.Before(nextLocal) {
			var pushErr error

			rotate, pushErr = pushLocal(ctx, client, collect, local, creds)
			nextLocal = time.Now().Add(retry.next(pushErr, interval))
		}

		if remote != nil {
			remote.poll(creds, now)
			rotate = remote.runDue(ctx, creds, now) || rotate
		}
		// Credential rotation is agent-initiated: the server only asks (a
		// push response header); nothing it sends is ever executed.
		if rotate {
			if next, err := rotateCredentials(client, credPath, creds); err != nil {
				log.Printf("credential rotation failed: %v", err)
			} else {
				creds = next

				log.Printf("credentials rotated and saved to %s", credPath)
			}
		}

		wake := nextLocal

		if remote != nil && !remote.unsupported {
			for _, t := range remote.targets {
				if t.nextAt.Before(wake) {
					wake = t.nextAt
				}
			}

			if poll := time.Now().Add(configPollInterval); poll.Before(wake) {
				wake = poll
			}
		}

		time.Sleep(time.Until(wake))
	}
}

// Keep a retry budget per target. A repeated 429 must not start a tight
// loop, and sleeping here would hold up every other target.
type retryState struct{ retrying bool }

func (r *retryState) next(err error, interval time.Duration) time.Duration {
	var retry *transport.RetryAfterError
	if !r.retrying && errors.As(err, &retry) {
		r.retrying = true
		return retry.After
	}

	r.retrying = false

	return interval
}

// pushLocal collects and pushes the agent's own machine. It returns
// whether the server asked the agent to rotate its credential.
func pushLocal(ctx context.Context, client *transport.Client, collect *snapshot.Collector, t target.Target, creds storedCredentials) (bool, error) {
	snap := collect.Collect(ctx, t)
	logCollectorErrors(t, snap)

	res, err := client.PushSnapshot(creds.AgentID, creds.AgentSecret, &snap)
	if err != nil {
		log.Printf("[%s] push failed: %v", t.Ref(), err)
		return false, err
	}

	log.Printf("[%s] pushed snapshot: os=%s/%s, %d packages, %d listening sockets, %d services, %d users",
		t.Ref(), snap.Host.OSFamily, snap.OS.ID, len(snap.Packages), len(snap.ListeningSockets), len(snap.Services), len(snap.Users))

	return res.RotateCredentials, nil
}

// Data directory: credentials.json and the ssh key. It must be a
// persistent, writable volume (docker: -v upkeep-agent-data:/var/lib/upkeep).
const (
	defaultDataDir = "/var/lib/upkeep"
	// legacyDataDir is where agents from before the rename kept their
	// credentials; still used when it holds them, so an upgraded agent
	// whose volume is mounted there doesn't re-enroll.
	legacyDataDir = "/var/lib/security-whatnot"
)

func resolveDataDir() string {
	if v := os.Getenv("SW_DATA_DIR"); v != "" {
		return v
	}

	if _, err := os.Stat(filepath.Join(legacyDataDir, "credentials.json")); err == nil {
		return legacyDataDir
	}

	return defaultDataDir
}

// logCollectorErrors surfaces failed collectors locally. They are also in
// the pushed snapshot, but an operator tailing the container log should not
// have to query the server to see that, say, the dpkg database is unreadable.
func logCollectorErrors(t target.Target, snap collector.Snapshot) {
	names := make([]string, 0, len(snap.Collectors))
	for name := range snap.Collectors {
		names = append(names, name)
	}

	sort.Strings(names)

	for _, name := range names {
		if st := snap.Collectors[name]; st.Status == collector.StatusError {
			log.Printf("[%s] collector %s failed: %s", t.Ref(), name, st.Error)
		}
	}
}

// localTarget is the host the agent runs on, visible read-only under
// SW_HOST_ROOT: in Docker the host's / bound non-recursively at /host,
// plus the few nested directories the collectors read bound under
// SW_HOST_EXTRA_ROOT (agent/docker-compose.example.yml); "/" for a
// bare-metal install.
func localTarget() *target.Local {
	hostRoot := envOr("SW_HOST_ROOT", "/host")
	if hostRoot == "/" {
		return target.NewLocal(hostRoot, "/proc")
	}

	return target.NewLocalWithExtra(hostRoot, envOr("SW_HOST_EXTRA_ROOT", target.DefaultExtraRoot), "/proc")
}

func dockerSocket() string { return envOr("SW_DOCKER_SOCKET", dockerapi.DefaultSocket) }

// warnReachableSockets is the startup self-check: host control sockets
// (Docker, containerd, systemd, D-Bus...) must not be reachable under the
// host root, or opting out of Docker collection means nothing. It is also
// reported on every push as the host_mount collector.
func warnReachableSockets(l *target.Local, dockerSocket string) {
	socks := l.ReachableSockets(dockerSocket)
	if len(socks) == 0 {
		return
	}

	log.Printf("WARN: %s", l.SocketWarning(socks))

	for _, s := range socks {
		log.Printf("WARN: reachable host socket: %s", filepath.Join(l.HostRoot(), s))
	}
}
