package main

import (
	"bytes"
	"strings"
	"testing"

	"github.com/pippinmole/limpet.sh/agent/internal/control"
	"github.com/pippinmole/limpet.sh/agent/internal/terminal"
)

func TestResumeOutput(t *testing.T) {
	var out, errs bytes.Buffer

	ui := terminal.New(&out, &errs, true)

	result := control.Response{State: "Reporting resumed"}
	if code := finishOperation(ui, "up", operationOptions{}, false, result, nil, ""); code != 0 || !strings.Contains(out.String(), "limpet status") || errs.Len() != 0 {
		t.Fatalf("resume: %d %q %q", code, out.String(), errs.String())
	}

	renderUpUnavailable(ui, "inactive")

	if !strings.Contains(errs.String(), "systemctl start limpet-agent") || !strings.Contains(errs.String(), "limpet up") {
		t.Fatal(errs.String())
	}
}
