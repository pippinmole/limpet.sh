package main

import (
	"bytes"
	"strings"
	"testing"

	"github.com/pippinmole/limpet.sh/agent/internal/control"
	"github.com/pippinmole/limpet.sh/agent/internal/terminal"
)

func TestOfflinePause(t *testing.T) {
	dir := t.TempDir()

	initial, err := pauseLock(dir, false)
	if err != nil {
		t.Fatal(err)
	}

	initial.Close()

	stopped := func() string { return "inactive" }
	if got := pauseOffline(dir, stopped); got.State != "unenrolled" {
		t.Fatal(got)
	}

	if err := saveCredentials(dir+"/credentials.json", storedCredentials{AgentID: "demo", AgentSecret: "test"}); err != nil {
		t.Fatal(err)
	}

	if got := pauseOffline(dir, func() string { return "activating" }); got.Error == "" {
		t.Fatal(got)
	}

	running, err := pauseLock(dir, false)
	if err != nil {
		t.Fatal(err)
	}

	if got := pauseOffline(dir, stopped); got.Error == "" {
		t.Fatal(got)
	}

	running.Close()

	if got, err := loadPaused(dir); got || err != nil {
		t.Fatalf("unexpected marker %v %v", got, err)
	}

	for _, want := range []string{"Reporting paused", alreadyPaused} {
		if got := pauseOffline(dir, stopped); got.State != want {
			t.Fatal(got)
		}
	}

	if got, err := loadPaused(dir); !got || err != nil {
		t.Fatalf("missing marker %v %v", got, err)
	}
}

func TestRenderDown(t *testing.T) {
	for _, tc := range []struct {
		r           control.Response
		state, want string
		code        int
	}{
		{control.Response{State: "Reporting paused"}, "", "across restarts", 0},
		{control.Response{State: alreadyPaused}, "", "limpet up", 0},
		{control.Response{State: "Reporting paused"}, "inactive", "systemctl start limpet-agent", 0},
		{control.Response{Error: "root required"}, "", "limpet down", 1},
		{control.Response{Error: "unconfigured", State: "unconfigured"}, "", "limpet up", 1},
		{control.Response{Error: "daemon unavailable"}, "active", "journalctl", 1},
	} {
		var out, errs bytes.Buffer

		code := renderDown(terminal.New(&out, &errs, true), tc.r, tc.state)
		if code != tc.code || !strings.Contains(out.String()+errs.String(), tc.want) || (code != 0 && out.Len() != 0) {
			t.Fatalf("%+v: %d %q %q", tc, code, out.String(), errs.String())
		}
	}
}
