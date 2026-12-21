package terminal

import (
	"bytes"
	"strings"
	"testing"
	"time"
)

func TestPlainStepAndSummary(t *testing.T) {
	var out, errOut bytes.Buffer

	r := New(&out, &errOut, true)
	p := r.Step("Collecting facts")
	p.Finish("Report sent (38 KB)")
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
	r.Error("bad\x1b[31m value", "", "limpet status")

	if strings.Contains(errOut.String(), "\x1b[") || !strings.Contains(errOut.String(), "limpet status") {
		t.Fatalf("unsafe or incomplete error: %q", errOut.String())
	}
}

func TestAccentMarksCommandsAndSanitizesControls(t *testing.T) {
	var out bytes.Buffer

	r := &Renderer{Out: &out, Err: &out}
	r.Next("Do this:", "limpet\tup")

	if want := "\n  Do this:\n    \x1b[2m$\x1b[0m \x1b[38;5;209mlimpet up\x1b[0m\n"; out.String() != want {
		t.Errorf("got %q, want %q", out.String(), want)
	}
}

func TestDuration(t *testing.T) {
	for _, tc := range []struct {
		d             time.Duration
		styled, plain string
	}{
		{time.Second, "1 second", "1s"},
		{10 * time.Second, "10 seconds", "10s"},
		{10 * time.Minute, "10 minutes", "10m"},
		{90 * time.Second, "1 minute 30 seconds", "1m30s"},
		{time.Hour, "1 hour", "1h"},
		{20*time.Hour + 5*time.Second, "20 hours 5 seconds", "20h0m5s"},
		{168 * time.Hour, "168 hours", "168h"},
	} {
		if got := (&Renderer{}).Duration(tc.d); got != tc.styled {
			t.Errorf("Duration(%v) = %q, want %q", tc.d, got, tc.styled)
		}

		got := (&Renderer{Plain: true}).Duration(tc.d)
		if parsed, err := time.ParseDuration(got); got != tc.plain || err != nil || parsed != tc.d {
			t.Errorf("plain Duration(%v) = %q, want %q", tc.d, got, tc.plain)
		}
	}
}

func TestTime(t *testing.T) {
	now := time.Date(2026, time.December, 21, 12, 0, 0, 0, time.UTC)
	for before, want := range map[time.Duration]string{
		-time.Hour: "just now", 0: "just now", 30 * time.Second: "30 seconds ago", 90 * time.Second: "1 minute ago",
		3 * time.Hour: "3 hours ago", 72 * time.Hour: "3 days ago",
	} {
		if row := (&Renderer{}).Time("At", now.Add(-before).Format(time.RFC3339), now); row.Value != want || row.Note == "" {
			t.Errorf("%v before: got %+v, want %q", before, row, want)
		}
	}

	if row := (&Renderer{}).Time("At", "garbage", now); row.Value != "garbage" {
		t.Errorf("unexpected timestamp not kept: %+v", row)
	}
}

func TestNarrowWrappingIsSafe(t *testing.T) {
	var out, errOut bytes.Buffer

	r := New(&out, &errOut, true)
	r.Success("X" + strings.Repeat("x", 100))

	if !strings.Contains(out.String(), strings.Repeat("x", 100)) {
		t.Fatal("summary was truncated")
	}
}

func TestConfirm(t *testing.T) {
	for plain, want := range map[bool]string{
		true: "[!] Log out?\n  Reporting stops.\n  History stays.\n\n? Continue? [y/N] ",
		false: "  \x1b[33m!\x1b[0m \x1b[1mLog out?\x1b[0m\n    Reporting stops.\n    History stays.\n\n" +
			"  \x1b[38;5;209m?\x1b[0m Continue? \x1b[2m[y/N]\x1b[0m ",
	} {
		var out, errOut bytes.Buffer

		r := &Renderer{Out: &out, Err: &errOut, Plain: plain}
		r.Confirm("Log out?", "Reporting stops.", "History stays.")

		if out.Len() != 0 || errOut.String() != want {
			t.Errorf("plain %v: got %q, want %q", plain, errOut.String(), want)
		}
	}
}
