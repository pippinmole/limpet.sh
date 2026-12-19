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

func TestConfigHelpHierarchy(t *testing.T) {
	for _, tc := range []struct {
		args         []string
		want, absent string
	}{
		{[]string{"--help"}, "config ", "config show"},
		{[]string{"config", "--help"}, "show ", "daemon"},
		{[]string{"config"}, "show ", "daemon"},
		{[]string{"help", "config", "show"}, "--json", "daemon"},
		{[]string{"--plain", "config", "-h"}, "set ", "daemon"},
		{[]string{"config", "set", "--help"}, "interval DURATION", "--json"},
		{[]string{"up", "--help"}, "--token-file", "daemon"},
		{[]string{"--help"}, "config ", "config set"},
	} {
		var out, errOut bytes.Buffer
		if code := dispatch(tc.args, &out, &errOut); code != 0 || errOut.Len() != 0 || !strings.Contains(out.String(), tc.want) || strings.Contains(out.String(), tc.absent) {
			t.Errorf("%v: status %d stdout %q stderr %q", tc.args, code, out.String(), errOut.String())
		}
	}
}

func TestUpRejectsInlineSecrets(t *testing.T) {
	for _, arg := range []string{"dummy-secret", "--token=dummy-secret", "--json=dummy-secret"} {
		var out, errOut bytes.Buffer
		if code := dispatch([]string{"up", arg}, &out, &errOut); code != 2 || out.Len() != 0 || strings.Contains(errOut.String(), "dummy-secret") {
			t.Fatalf("status %d stdout %q stderr %q", code, out.String(), errOut.String())
		}
	}
}

func TestHelpDescribesRelatedCommands(t *testing.T) {
	for _, tc := range []struct{ cmd, want string }{
		{"down", "limpet up"},
		{"logout", "limpet down"},
		{"daemon", "limpet status"},
		{"check-mounts", "exit code 1"},
		{"sync", "limpet status"},
	} {
		var out bytes.Buffer
		if code := dispatch([]string{tc.cmd, "--help"}, &out, nil); code != 0 || !strings.Contains(out.String(), tc.want) {
			t.Errorf("%s: %d %q", tc.cmd, code, out.String())
		}
	}
}
