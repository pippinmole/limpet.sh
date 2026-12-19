package terminal

import (
	"bytes"
	"strings"
	"testing"

	"charm.land/lipgloss/v2"
	"github.com/charmbracelet/x/ansi"
)

func TestFrameWidths(t *testing.T) {
	for _, width := range []int{18, 32, 52, 72} {
		var buf bytes.Buffer

		r := &Renderer{Out: &buf, Err: &buf}
		closeFrame := r.openFrame("limpet up", width)
		r.Line(r.Out, r.Command("https://"+strings.Repeat("a", 95)+".example"))
		r.Success("Connected to Limpet")
		r.Error("invalid\x1b[31m URL", "Retry with sudo limpet up --server URL")
		closeFrame()

		output := ansi.Strip(buf.String())
		for _, part := range []string{"╭", "limpet.sh", "limpet up", "╰", "[31m"} {
			if !strings.Contains(output, part) {
				t.Errorf("missing %q at %d:\n%s", part, width, output)
			}
		}

		for _, line := range strings.Split(strings.TrimSuffix(output, "\n"), "\n") {
			if got := lipgloss.Width(line); got != width {
				t.Errorf("width %d, want %d: %q", got, width, line)
			}
		}
	}
}

func TestPlainFrame(t *testing.T) {
	var buf bytes.Buffer

	r := New(&buf, &buf, false)
	closeFrame := r.Frame("limpet up")

	r.Success("Connected")
	closeFrame()

	if got := buf.String(); got != "[ok] Connected\n" {
		t.Fatalf("plain frame: %q", got)
	}
}
