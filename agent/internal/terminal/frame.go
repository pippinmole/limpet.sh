package terminal

import (
	"fmt"
	"io"
	"os"
	"strings"

	"charm.land/lipgloss/v2"
	"github.com/charmbracelet/x/ansi"
	"golang.org/x/term"
)

var (
	accent   = lipgloss.NewStyle().Bold(true).Foreground(lipgloss.Color("209"))
	edge     = lipgloss.NewStyle().Foreground(lipgloss.Color("245"))
	emphasis = lipgloss.NewStyle().Bold(true)
)

// Frame streams a bordered command without taking over the screen. Defer the
// returned function so errors and early returns also close the border.
func (r *Renderer) Frame(title string) func() {
	if r.Plain {
		return func() {}
	}

	width := 72

	if f, ok := r.Out.(*os.File); ok {
		if cols, _, err := term.GetSize(int(f.Fd())); err == nil && cols > 0 {
			width = min(width, cols)
		}
	}

	return r.openFrame(title, width)
}

func (r *Renderer) openFrame(title string, width int) func() {
	if width < 12 {
		r.Plain = true
		return func() {}
	}

	r.width = width
	rule := strings.Repeat("─", width-2)
	fmt.Fprintln(r.Out, edge.Render("╭"+rule+"╮"))

	logo := strings.Trim(banner, "\n")

	heading := accent.Render("›") + " " + emphasis.Render(Clean(title))
	switch {
	case lipgloss.Width(logo) > width-4:
		// Stack the original mark above the wordmark on narrow terminals.
		if width >= 22 {
			for _, line := range strings.Split(logo, "\n") {
				r.Line(r.Out, ansi.Cut(line, 0, 18))
			}
		}

		r.Line(r.Out, "  "+accent.Render("limpet")+".sh")
	case lipgloss.Width(heading)+26 <= width:
		lines := strings.Split(logo, "\n")
		lines[6] += "     " + heading
		r.Line(r.Out, strings.Join(lines, "\n"))

		heading = ""
	default:
		r.Line(r.Out, logo)
	}

	if heading != "" {
		r.Line(r.Out, "  "+heading)
	}

	fmt.Fprintln(r.Out, edge.Render("├"+rule+"┤"))

	return func() {
		fmt.Fprintln(r.Out, edge.Render("╰"+rule+"╯"))
		r.width = 0
	}
}

// Line accepts styled content. Clean external values before styling them.
func (r *Renderer) Line(w io.Writer, s string) {
	if r.width == 0 {
		fmt.Fprintln(w, s)
		return
	}

	fmt.Fprintln(w, r.row(s))
}

func (r *Renderer) row(s string) string {
	row := lipgloss.NewStyle().Width(r.width).PaddingRight(1).
		Border(lipgloss.RoundedBorder(), false, true, false, true).
		BorderForeground(lipgloss.Color("245"))
		// Leave a spare cell for whitespace at a soft line break.
	return row.Render(ansi.Wrap(s, r.width-4, ""))
}

func (r *Renderer) input(s string) string {
	offset := 1 + lipgloss.Width(s)
	if r.width == 0 {
		return s
	}

	if offset >= r.width-2 {
		return edge.Render("│") + s
	}

	return fmt.Sprintf("%s\r\x1b[%dC", r.row(s), offset)
}

// Panel renders the command frame in memory for an in-place Bubble Tea view.
func Panel(title, body string, width int) string {
	var out strings.Builder

	r := Renderer{Out: &out}
	closeFrame := r.openFrame(title, width)
	r.Line(&out, body)
	closeFrame()

	return strings.TrimSuffix(out.String(), "\n")
}
