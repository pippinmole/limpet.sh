package main

import (
	"bytes"
	"net"
	"os"
	"strings"
	"testing"
)

func TestMountReport(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("LIMPET_HOST_ROOT", dir)
	t.Setenv("LIMPET_HOST_EXTRA_ROOT", dir)

	check := func(code int, want string) {
		t.Helper()

		var out, errs bytes.Buffer

		got := dispatch([]string{"check-mounts"}, &out, &errs)
		if got != code || !strings.Contains(out.String(), want) || errs.Len() != 0 {
			t.Fatalf("got %d %q %q", got, out.String(), errs.String())
		}
	}

	check(0, "No host sockets detected")

	if err := os.Mkdir(dir+"/run", 0o700); err != nil {
		t.Fatal(err)
	}

	listener, err := net.Listen("unix", dir+"/run/test.sock")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()

	check(1, "bind-recursive=disabled")
	t.Setenv("LIMPET_HOST_ROOT", dir+"/missing")
	check(0, "Host root unavailable")
	t.Setenv("LIMPET_HOST_ROOT", "/")
	check(0, "Local filesystem")
}
