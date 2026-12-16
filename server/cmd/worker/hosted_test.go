package main

import (
	"encoding/base64"
	"strings"
	"testing"
)

func TestHostedStartup(t *testing.T) {
	if got := hostedProblems(false, true, ""); len(got) != 0 {
		t.Fatalf("self-hosted startup errors: %v", got)
	}

	got := strings.Join(hostedProblems(true, true, ""), "\n")
	for _, setting := range []string{"LIMPET_SECRETS_KEY", "LIMPET_NOTIFY_ALLOW_PRIVATE_NETWORKS"} {
		if !strings.Contains(got, setting) {
			t.Errorf("missing %s from %s", setting, got)
		}
	}

	if got := hostedProblems(true, false, base64.StdEncoding.EncodeToString(make([]byte, 32))); len(got) != 0 {
		t.Fatalf("valid hosted startup errors: %v", got)
	}
}
