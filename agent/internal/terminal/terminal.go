// Package terminal renders concise, accessible command line output.
package terminal

import (
	"fmt"
	"io"
	"os"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	"golang.org/x/term"
)

// Renderer writes styled summaries and progress to the requested streams.
// Progress is intended for stderr; command results belong on stdout.
type Renderer struct {
	Out, Err io.Writer
	Plain    bool
	mu       sync.Mutex
}

// New creates a renderer. Styling is disabled for redirected output, dumb
// terminals, NO_COLOR, or when plain is requested.
func New(out, errOut io.Writer, plain bool) *Renderer {
	if out == nil {
		out = io.Discard
	}

	if errOut == nil {
		errOut = io.Discard
	}

	plain = plain || os.Getenv("NO_COLOR") != "" || os.Getenv("TERM") == "dumb"

	for _, stream := range []io.Writer{out, errOut} {
		f, ok := stream.(*os.File)
		if !ok || !term.IsTerminal(int(f.Fd())) {
			plain = true
		}
	}

	return &Renderer{Out: out, Err: errOut, Plain: plain}
}

// The palette. The accent marks only things the user can type; green, yellow and
// red appear only on state marks.
const (
	bold   = "1"
	dim    = "2"
	red    = "31"
	green  = "32"
	yellow = "33"
	accent = "38;5;209"
)

func (r *Renderer) color(code, s string) string {
	if r == nil || r.Plain {
		return s
	}

	return "\x1b[" + code + "m" + s + "\x1b[0m"
}

// indent is the left margin of styled output. Plain output has none.
func (r *Renderer) indent() string {
	if r.Plain {
		return ""
	}

	return "  "
}

// Gap separates blocks of styled output with a blank line.
func (r *Renderer) Gap(w io.Writer) {
	if !r.Plain {
		fmt.Fprintln(w)
	}
}

// line writes "mark message", with the first letter capitalized.
func (r *Renderer) line(w io.Writer, mark, message string) {
	fmt.Fprintf(w, "%s%s %s\n", r.indent(), mark, sentence(Clean(message)))
}

// mark is a colored symbol, or its ASCII equivalent in plain output.
func (r *Renderer) mark(code, symbol, ascii string) string {
	if r.Plain {
		return ascii
	}

	return r.color(code, symbol)
}

// Error prints an error on stderr, with an optional explanation and command to run.
func (r *Renderer) Error(message, detail, command string) {
	r.line(r.Err, r.mark(red, "✖", "x"), message)

	if detail != "" {
		fmt.Fprintf(r.Err, "%s  %s\n", r.indent(), Clean(detail))
	}

	if command != "" {
		fmt.Fprintf(r.Err, "%s  %s\n", r.indent(), r.prompt(command))
	}
}

// Success prints a successful result on stdout.
func (r *Renderer) Success(message string) {
	r.line(r.Out, r.mark(green, "✔", "[ok]"), message)
}

// Warn prints a warning on stdout.
func (r *Renderer) Warn(message string) {
	r.line(r.Out, r.mark(yellow, "!", "[!]"), message)
}

// Fail prints a failed check on stdout, as part of a report.
func (r *Renderer) Fail(message string) {
	r.line(r.Out, r.mark(red, "✖", "x"), message)
}

// Skip prints something that was not found or not done, without alarm.
func (r *Renderer) Skip(message string) {
	fmt.Fprintf(r.Out, "%s%s\n", r.indent(), r.color(dim, "- "+Clean(message)))
}

// Detail prints secondary text below a result.
func (r *Renderer) Detail(message string) {
	fmt.Fprintf(r.Out, "%s  %s\n", r.indent(), r.color(dim, Clean(message)))
}

// Level is how a state should read at a glance.
type Level string

const (
	Good    Level = green
	Waiting Level = yellow
	Bad     Level = red
)

// State prints a command's headline state, with an optional explanation.
func (r *Renderer) State(level Level, state, detail string) {
	if r.Plain {
		fmt.Fprintln(r.Out, state)
	} else {
		fmt.Fprintf(r.Out, "  %s %s\n", r.color(string(level), "●"), r.color(bold, state))
	}

	if detail != "" {
		fmt.Fprintf(r.Out, "%s  %s\n", r.indent(), Clean(detail))
	}
}

// Row is a labeled value. Note is secondary text, left out of plain output.
type Row struct{ Label, Value, Note string }

// Rows prints aligned rows on stdout, skipping those without a value.
func (r *Renderer) Rows(rows ...Row) {
	labels, values := 0, 0

	for _, row := range rows {
		if row.Value == "" {
			continue
		}

		labels = max(labels, utf8.RuneCountInString(row.Label))

		if row.Note != "" {
			values = max(values, utf8.RuneCountInString(row.Value))
		}
	}

	for _, row := range rows {
		if row.Value == "" {
			continue
		}

		value := Clean(row.Value)
		if row.Note != "" && !r.Plain {
			value = fmt.Sprintf("%-*s  %s", values, value, r.color(dim, Clean(row.Note)))
		}

		fmt.Fprintf(r.Out, "%s%-*s   %s\n", r.indent(), labels, row.Label, value)
	}
}

// Heading prints a title on w.
func (r *Renderer) Heading(w io.Writer, title string) {
	fmt.Fprintf(w, "%s%s\n", r.indent(), r.color(bold, title))
	r.Gap(w)
}

// Next suggests a command to run, introduced by lead.
func (r *Renderer) Next(lead, command string) {
	r.Gap(r.Out)
	fmt.Fprintf(r.Out, "%s%s\n%s  %s\n", r.indent(), lead, r.indent(), r.prompt(command))
}

func (r *Renderer) prompt(command string) string {
	return r.color(dim, "$") + " " + r.color(accent, Clean(command))
}

// Ask writes a question to stderr and leaves the cursor after it.
func (r *Renderer) Ask(question, note string) error {
	if note != "" {
		note = " " + r.color(dim, "("+note+")")
	}

	_, err := fmt.Fprintf(r.Err, "%s%s %s%s: ", r.indent(), r.color(accent, "?"), question, note)

	return err
}

// Note writes secondary text to stderr, next to a prompt.
func (r *Renderer) Note(message string) {
	fmt.Fprintf(r.Err, "%s%s\n", r.indent(), r.color(dim, message))
}

// Confirm writes a warning and a default-no prompt to stderr.
func (r *Renderer) Confirm(title, action, consequence string) {
	fmt.Fprintf(r.Err, "%s%s %s\n", r.indent(), r.mark(yellow, "!", "[!]"), r.color(bold, title))
	fmt.Fprintf(r.Err, "%s  %s\n%s  %s\n\n", r.indent(), action, r.indent(), consequence)
	fmt.Fprintf(r.Err, "%s%s Continue? %s ", r.indent(), r.color(accent, "?"), r.color(dim, "[y/N]"))
}

// Step begins a live progress step. Call Finish to replace it with a stable result.
func (r *Renderer) Step(message string) *Progress {
	p := &Progress{r: r, message: Clean(message), stop: make(chan struct{}), done: make(chan struct{})}
	if r == nil {
		return p
	}

	if r.Plain {
		fmt.Fprintf(r.Err, "... %s\n", p.message)
		close(p.done)

		return p
	}

	go func() {
		defer close(p.done)

		frames := []string{"⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"}

		t := time.NewTicker(100 * time.Millisecond)
		defer t.Stop()

		i := 0

		for {
			select {
			case <-p.stop:
				return
			case <-t.C:
				r.mu.Lock()
				fmt.Fprintf(r.Err, "\r  %s %s...", r.color(accent, frames[i%len(frames)]), p.message)
				r.mu.Unlock()

				i++
			}
		}
	}()

	return p
}

// Clean replaces terminal control characters in externally supplied text.
func Clean(s string) string {
	return strings.Map(func(c rune) rune {
		if unicode.IsControl(c) {
			return ' '
		}

		return c
	}, s)
}

// sentence capitalizes the first letter: daemon errors start in lowercase.
func sentence(s string) string {
	first, size := utf8.DecodeRuneInString(s)
	if size == 0 {
		return s
	}

	return string(unicode.ToUpper(first)) + s[size:]
}

// Progress is a live operation. Finish stops animation and writes its result.
type Progress struct {
	r          *Renderer
	message    string
	stop, done chan struct{}
	once       sync.Once
}

// Stop ends the animation and clears its line, so any result can follow.
func (p *Progress) Stop() {
	if p == nil || p.r == nil {
		return
	}

	p.once.Do(func() {
		if !p.r.Plain {
			close(p.stop)
			<-p.done
			fmt.Fprint(p.r.Err, "\r\x1b[2K")
		}
	})
}

// Finish replaces the animation with a successful result.
func (p *Progress) Finish(result string) {
	if p == nil || p.r == nil {
		return
	}

	p.Stop()
	p.r.Success(result)
}
