package terminal

import (
	"bytes"
	"strings"
	"testing"
)

func TestPlainStepAndSummary(t *testing.T) {
	var out, errOut bytes.Buffer

	r := New(&out, &errOut, true)
	p := r.Step("Collecting facts")
	p.Finish(true, "Report sent (38 KB)")
	r.Warn("Reboot required")

	if strings.Contains(out.String()+errOut.String(), "\x1b[") {
		t.Fatal("plain output contains ANSI escape")
	}

	if !strings.Contains(errOut.String(), "Collecting facts") || !strings.Contains(out.String(), "Report sent") {
		t.Fatalf("missing progress/result: %q %q", errOut.String(), out.String())
	}
}

func TestErrorSanitizesControlsAndGuides(t *testing.T) {
	var out, errOut bytes.Buffer

	r := New(&out, &errOut, true)
	r.Error("bad\x1b[31m value", "limpet status")

	if strings.Contains(errOut.String(), "\x1b[") || !strings.Contains(errOut.String(), "limpet status") {
		t.Fatalf("unsafe or incomplete error: %q", errOut.String())
	}
}

func TestCommandUsesBoldCyanAndSanitizesControls(t *testing.T) {
	var out, errOut bytes.Buffer

	r := New(&out, &errOut, false)
	if got := r.Command("limpet\tup"); got != "limpet up" {
		t.Errorf("redirected command = %q, want plain text", got)
	}

	r.Plain = false
	if got := r.Command("limpet\tup"); got != "\x1b[1;36mlimpet up\x1b[0m" {
		t.Errorf("styled command = %q, want bold cyan", got)
	}
}

func TestNarrowWrappingIsSafe(t *testing.T) {
	var out, errOut bytes.Buffer

	r := New(&out, &errOut, true)
	r.Success(strings.Repeat("x", 100))

	if !strings.Contains(out.String(), strings.Repeat("x", 100)) {
		t.Fatal("summary was truncated")
	}
}

func TestBannerAndConfirmation(t *testing.T) {
	for _, plain := range []bool{true, false} {
		var out, errOut bytes.Buffer

		r := &Renderer{Out: &out, Err: &errOut, Plain: plain}
		r.Banner(r.Out)
		r.Confirm("Log out?", "Reporting stops.", "History stays.")

		if plain && (out.Len() != 0 || strings.Contains(errOut.String(), "\x1b")) {
			t.Fatal("decorated plain output")
		}

		if !plain && (!strings.Contains(out.String(), "limpet") || !strings.Contains(errOut.String(), "⚠")) {
			t.Fatal("missing banner or warning")
		}

		if !strings.Contains(errOut.String(), "Reporting stops.\n  History stays.") || !strings.HasSuffix(errOut.String(), "[y/N] ") {
			t.Fatalf("unexpected prompt: %q", errOut.String())
		}
	}
}
