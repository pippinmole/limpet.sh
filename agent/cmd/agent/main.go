// Command agent is the limpet host agent: a small, read-only,
// outbound-only fact collector. It never accepts inbound network connections and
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
	"sync"
	"sync/atomic"
	"time"

	"github.com/pippinmole/limpet.sh/agent/internal/collector"
	"github.com/pippinmole/limpet.sh/agent/internal/control"
	"github.com/pippinmole/limpet.sh/agent/internal/dockerapi"
	"github.com/pippinmole/limpet.sh/agent/internal/snapshot"
	"github.com/pippinmole/limpet.sh/agent/internal/target"
	"github.com/pippinmole/limpet.sh/agent/internal/transport"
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
	// systemd and the container image start the agent without arguments.
	if len(os.Args) == 1 && filepath.Base(os.Args[0]) != "limpet" {
		runDaemon()
		return
	}

	os.Exit(dispatch(os.Args[1:], os.Stdout, os.Stderr))
}

func runDaemon() {
	serverURL := envOr("LIMPET_SERVER_URL", "")

	managed := os.Getenv("RUNTIME_DIRECTORY") == "/run/limpet"
	if serverURL == "" && (!managed || os.Getenv("LIMPET_ENROLLMENT_TOKEN") != "") {
		log.Fatal("LIMPET_SERVER_URL is required")
	}
	// Before anything else, so it shows even if enrollment then fails.
	local := localTarget()
	warnReachableSockets(local, dockerSocket())

	dataDir := resolveDataDir()
	interval := 15 * time.Minute

	if v := os.Getenv("LIMPET_INTERVAL"); v != "" {
		d, err := parseInterval(v)
		if err != nil {
			log.Fatalf("invalid LIMPET_INTERVAL: %v", err)
		}

		interval = d
	}

	if managed && serverURL != "" {
		normalized, err := parseServer(serverURL)
		if err != nil {
			log.Fatal(err)
		}

		serverURL = normalized
	}

	client := transport.New(serverURL)
	credPath := filepath.Join(dataDir, "credentials.json")

	creds, err := readEnrollmentCredentials(credPath)
	if !managed || os.Getenv("LIMPET_ENROLLMENT_TOKEN") != "" {
		creds, err = loadOrEnroll(client, credPath)
	} else if errors.Is(err, os.ErrNotExist) {
		err = nil
	}

	if err != nil {
		log.Fatalf("enrollment failed: %v", err)
	}

	if managed && creds.AgentID != "" {
		if err := bindServer(credPath, serverURL, &creds); err != nil {
			log.Fatal(err)
		}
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

	keyPath, keyFromEnv := os.LookupEnv("LIMPET_SSH_KEY_FILE")
	if !keyFromEnv {
		keyPath = filepath.Join(dataDir, "ssh", "id_ed25519")
	}

	if signer, err := loadOrCreateSSHKey(keyPath, !keyFromEnv); err != nil {
		log.Printf("remote targets disabled: ssh key %s: %v", keyPath, err)
	} else {
		remote = newRemoteRunner(client, signer, &remoteCollect, interval)
		log.Printf("ssh public key for remote targets: %s", remote.pubLine)
	}

	var tracker control.Tracker

	ops := newOperations()

	var paused atomic.Bool

	// Exclude offline pause writes from the first marker read until exit.
	var pauseGuard *os.File

	if managed {
		pauseGuard, err = pauseLock(dataDir, false)
		if err != nil {
			log.Fatalf("lock pause state: %v", err)
		}
	}

	initial, err := loadPaused(dataDir)
	if err != nil {
		log.Fatalf("read pause state: %v", err)
	}

	paused.Store(initial)

	if initial {
		log.Print("agent is paused")
	}

	var enrolled atomic.Bool
	enrolled.Store(creds.AgentID != "")

	enrollments := make(chan storedCredentials, 1)

	// Identity changes exclude queued control work, so a request can never
	// carry across from one enrollment to another.
	var identity sync.RWMutex

	if managed {
		listener, err := control.Listen(control.SocketPath, func(op, token, expectedServer string) control.Response {
			if op == "logout" || op == "logout-local" || op == "enroll" || op == "reauth" {
				if !identity.TryLock() {
					return control.Response{Error: "another operation is in progress"}
				}
				defer identity.Unlock()

				if op == "logout" || op == "logout-local" {
					if !enrolled.Load() {
						return control.Response{State: "Already logged out"}
					}

					return ops.request(op)
				}

				if serverURL == "" || (expectedServer != "" && expectedServer != serverURL) {
					return control.Response{Error: "API URL missing or changed. Run sudo limpet up again"}
				}

				lock, err := lockEnrollment(dataDir)
				if err != nil {
					return control.Response{Error: err.Error()}
				}
				defer lock.Close()

				if validateToken(token) != nil {
					return control.Response{Error: "invalid enrollment token"}
				}

				if enrolled.Load() {
					if op != "reauth" {
						return control.Response{Error: "already enrolled"}
					}

					if result := ops.request("logout"); result.Error != "" {
						return result
					}
				}

				saved, saveErr := enrollWithToken(client, credPath, token)
				if saveErr != nil {
					return control.Response{State: "unenrolled", Error: "enrollment failed. Check token, server and local storage", Hint: loginHint}
				}

				enrollments <- saved

				enrolled.Store(true)

				return control.Response{State: "Enrolled"}
			}

			if op == "config" {
				info, err := os.Stat(collect.DockerSocket)
				return control.Response{ServerURL: serverURL, IntervalSeconds: int(interval.Seconds()), Docker: err == nil && info.Mode()&os.ModeSocket != 0}
			}

			if op == "sync" || op == "down" || op == "up" {
				if !identity.TryRLock() {
					return control.Response{Error: "identity change in progress"}
				}
				defer identity.RUnlock()

				if serverURL == "" {
					return control.Response{State: "unconfigured", Error: "Run sudo limpet up to configure this host"}
				}

				if !enrolled.Load() {
					if op == "up" {
						return control.Response{State: "unenrolled", Error: "Run limpet up in a terminal or use --token-file PATH or --token-file -"}
					}

					return control.Response{State: "unenrolled", Error: "Run limpet up to enroll this host"}
				}

				return ops.request(op)
			}

			if op != "status" {
				return control.Response{Error: "unsupported operation"}
			}

			response := tracker.Snapshot()

			response.ServerURL = serverURL
			if serverURL == "" {
				response.State = "unconfigured"
			} else if !enrolled.Load() {
				response.State = "unenrolled"
			}

			if paused.Load() && enrolled.Load() {
				response.State = "paused"
				response.Error = ""
			}

			response.Version = version
			response.IntervalSeconds = int(interval.Seconds())

			return response
		})
		if err != nil {
			log.Fatalf("control socket: %v", err)
		}
		defer pauseGuard.Close()
		defer listener.Close()
	}

	ctx := context.Background()

	var (
		nextLocal time.Time
		retry     retryState
	)

	var (
		retryUntil time.Time
		command    string
	)

	for {
		if creds.AgentID == "" {
			creds = <-enrollments
		}

		op := command
		command = ""

		if op == "logout" || op == "logout-local" {
			result := logout(client, credPath, creds, op == "logout-local")
			if result.Error == "" {
				creds = storedCredentials{}

				tracker.Reset()

				nextLocal, retryUntil, retry = time.Time{}, time.Time{}, retryState{}

				paused.Store(false)

				if remote != nil {
					remote = newRemoteRunner(client, remote.signer, &remoteCollect, interval)
				}

				enrolled.Store(false)
			}

			ops.complete(op, result)

			continue
		}

		if op == "down" || op == "up" {
			want := op == "down"

			result := control.Response{State: "Reporting resumed"}
			if want {
				result.State = "Reporting paused"
				if paused.Load() {
					result.State = alreadyPaused
				}
			} else if !paused.Load() {
				switch tracker.Snapshot().State {
				case "reporting":
					result.State = "Already connected to " + serverURL
				case "upload failed":
					result = control.Response{Error: "Last upload failed", Hint: "Run sudo limpet sync to retry."}
				default:
					result.State = "Awaiting first report"
				}
			}

			if paused.Load() != want {
				if err := savePaused(dataDir, want); err != nil {
					result = control.Response{Error: "cannot persist pause state"}
				} else {
					paused.Store(want)

					if !want {
						nextLocal = time.Time{}
					}
				}
			}

			ops.complete(op, result)
		} else if paused.Load() && op != "" {
			ops.complete(op, control.Response{Error: "agent is paused. Run sudo limpet up"})
		}

		if paused.Load() {
			command = <-ops.wake
			continue
		}

		now := time.Now()
		rotate := false

		if op == "sync" {
			if err := syncAllowed(paused.Load(), creds.AgentID != "", retryUntil, now); err != nil {
				ops.complete(op, control.Response{Error: err.Error()})
				op = ""
			} else {
				nextLocal = time.Time{}
			}
		}

		if !now.Before(nextLocal) && !now.Before(retryUntil) {
			var pushErr error

			tracker.Attempt()

			var summary string

			rotate, summary, pushErr = pushLocal(ctx, client, collect, local, creds)
			tracker.Result(pushErr)
			nextLocal = time.Now().Add(retry.next(pushErr, interval))

			var delay *transport.RetryAfterError
			if errors.As(pushErr, &delay) {
				retryUntil = time.Now().Add(delay.After)
				if nextLocal.Before(retryUntil) {
					nextLocal = retryUntil
				}
			}

			if op == "sync" {
				result := control.Response{State: summary + ". Report sent"}
				if pushErr != nil {
					result = control.Response{Error: tracker.Snapshot().Error}
				}

				ops.complete(op, result)
			}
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
		if wake.Before(retryUntil) {
			wake = retryUntil
		}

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

		select {
		case command = <-ops.wake:
		case <-time.After(time.Until(wake)):
		}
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
func pushLocal(ctx context.Context, client *transport.Client, collect *snapshot.Collector, t target.Target, creds storedCredentials) (bool, string, error) {
	snap := collect.Collect(ctx, t)
	logCollectorErrors(t, snap)

	res, err := client.PushSnapshot(creds.AgentID, creds.AgentSecret, &snap)
	if err != nil {
		log.Printf("[%s] push failed: %v", t.Ref(), err)
		return false, "", err
	}

	log.Printf("[%s] pushed snapshot: os=%s/%s, %d packages, %d listening sockets, %d services, %d users",
		t.Ref(), snap.Host.OSFamily, snap.OS.ID, len(snap.Packages), len(snap.ListeningSockets), len(snap.Services), len(snap.Users))

	return res.RotateCredentials, syncSummary(snap), nil
}

// Data directory: credentials.json and the ssh key. It must be a
// persistent, writable volume (docker: -v limpet-agent-data:/var/lib/limpet).
const defaultDataDir = "/var/lib/limpet"

func resolveDataDir() string {
	if v := os.Getenv("LIMPET_DATA_DIR"); v != "" {
		return v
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
// LIMPET_HOST_ROOT: in Docker the host's / bound non-recursively at /host,
// plus the few nested directories the collectors read bound under
// LIMPET_HOST_EXTRA_ROOT (agent/docker-compose.example.yml); "/" for a
// bare-metal install.
func localTarget() *target.Local {
	hostRoot := envOr("LIMPET_HOST_ROOT", "/host")
	if hostRoot == "/" {
		return target.NewLocal(hostRoot, "/proc")
	}

	return target.NewLocalWithExtra(hostRoot, envOr("LIMPET_HOST_EXTRA_ROOT", target.DefaultExtraRoot), "/proc")
}

func dockerSocket() string { return envOr("LIMPET_DOCKER_SOCKET", dockerapi.DefaultSocket) }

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
