package main

import (
	"bytes"
	"strings"
	"testing"
)

func TestDispatchInformationalCommandsWithoutEnvironment(t *testing.T) {
	for _, command := range [][]string{{"--help"}, {"--version"}, {"-version"}, {"daemon", "--help"}, {"check-mounts", "-h"}} {
		var out, errOut bytes.Buffer
		if code := dispatch(command, &out, &errOut); code != 0 {
			t.Fatalf("dispatch(%v) = %d", command, code)
		}

		if out.Len() == 0 || errOut.Len() != 0 {
			t.Fatalf("dispatch(%v): stdout=%q stderr=%q", command, out.String(), errOut.String())
		}
	}
}

func TestDispatchUnknownCommandFailsBeforeEnvironmentOrNetwork(t *testing.T) {
	t.Setenv("LIMPET_SERVER_URL", "")

	var out, errOut bytes.Buffer
	if code := dispatch([]string{"not-a-command"}, &out, &errOut); code == 0 {
		t.Fatal("unknown command succeeded")
	}

	if out.Len() != 0 || !strings.Contains(errOut.String(), "unknown command") {
		t.Fatalf("stdout=%q stderr=%q", out.String(), errOut.String())
	}
}
