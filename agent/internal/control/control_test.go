package control

import (
	"errors"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"sync"
	"testing"
)

func TestAuthorization(t *testing.T) {
	for _, op := range []string{"status", "config"} {
		if !authorized(1000, op) {
			t.Errorf("uid 1000 denied %s", op)
		}
	}

	for _, op := range []string{"enroll", "logout", "logout-local", "reauth", "down", "up", "sync", "unknown", ""} {
		if authorized(1000, op) {
			t.Errorf("uid 1000 allowed %s", op)
		}

		if op != "unknown" && op != "" && !authorized(0, op) {
			t.Errorf("root denied %s", op)
		}
	}

	if authorized(0, "unknown") {
		t.Fatal("root allowed unknown operation")
	}
}

func TestListenCallAndDirectoryGuard(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("peer credential transport is Linux-only")
	}

	dir := t.TempDir()
	path := filepath.Join(dir, "agent.sock")

	s, err := Listen(path, func(op, _, _ string) Response { return Response{State: op} })
	if err != nil {
		if errors.Is(err, os.ErrPermission) {
			t.Skipf("Unix socket unavailable in sandbox: %v", err)
		}

		t.Fatal(err)
	}
	defer s.Close()

	r, err := Call(path, "status")
	if err != nil {
		t.Fatal(err)
	}

	if r.State != "status" {
		t.Fatalf("got state %q", r.State)
	}

	if _, err := Call(path, "shell"); err == nil {
		t.Fatal("unknown operation succeeded")
	}

	file := filepath.Join(dir, "owned")
	if err := os.WriteFile(file, []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}

	if _, err := Listen(file, func(string, string, string) Response { return Response{} }); err == nil {
		t.Fatal("replaced non-socket")
	}
}

func TestTrackerFailureAfterSuccess(t *testing.T) {
	var tracker Tracker
	tracker.Attempt()
	tracker.Result(nil)
	tracker.Attempt()
	tracker.Result(errors.New("https://secret.example/token?key=abc"))

	r := tracker.Snapshot()
	if r.State != "upload failed" || r.LastAttempt == "" || r.LastSuccess == "" {
		t.Fatalf("unexpected snapshot: %+v", r)
	}

	if r.Error != "server rejected upload" || filepath.Base(r.Error) != r.Error {
		t.Fatalf("failure not sanitized: %q", r.Error)
	}
}

func TestTrackerConcurrentSnapshot(t *testing.T) {
	var (
		tracker Tracker
		wg      sync.WaitGroup
	)
	for i := 0; i < 12; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()

			for n := 0; n < 100; n++ {
				tracker.Attempt()
				tracker.Result(nil)
				_ = tracker.Snapshot()
			}
		}()
	}

	wg.Wait()

	if tracker.Snapshot().LastSuccess == "" {
		t.Fatal("missing success")
	}
}

func TestListenerProtectsActiveSocketAndRecoversStaleSocket(t *testing.T) {
	dir, err := os.MkdirTemp("/tmp", "limpet-sock-") //nolint:usetesting // Short paths for Unix sockets on macOS.
	if err != nil {
		t.Fatal(err)
	}

	t.Cleanup(func() { os.RemoveAll(dir) })

	path := filepath.Join(dir, "agent.sock")

	original, err := net.ListenUnix("unix", &net.UnixAddr{Net: "unix", Name: path})
	if err != nil {
		t.Fatal(err)
	}

	original.SetUnlinkOnClose(false)
	defer original.Close()

	handle := func(string, string, string) Response { return Response{} }
	if other, err := Listen(path, handle); err == nil {
		other.Close()
		t.Fatal("second daemon replaced a live socket")
	}

	conn, err := net.Dial("unix", path)
	if err != nil {
		t.Fatalf("original socket inaccessible: %v", err)
	}

	conn.Close()

	if err := original.Close(); err != nil {
		t.Fatal(err)
	}

	replacement, err := Listen(path, handle)
	if err != nil {
		t.Fatalf("recover stale socket: %v", err)
	}

	replacement.Close()
}
