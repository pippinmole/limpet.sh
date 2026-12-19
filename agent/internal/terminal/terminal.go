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

	"github.com/charmbracelet/x/ansi"
	"golang.org/x/term"
)

// Renderer writes styled summaries and progress to the requested streams.
// Progress is intended for stderr; command results belong on stdout.
type Renderer struct {
	Out, Err io.Writer
	Plain    bool
	width    int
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

func (r *Renderer) color(code, s string) string {
	if r == nil || r.Plain {
		return s
	}

	return "\x1b[" + code + "m" + s + "\x1b[0m"
}

// Help highlights Cobra section headings.
func (r *Renderer) Help(s string) {
	if r == nil {
		return
	}

	if !r.Plain {
		for _, heading := range []string{"Usage:", "Reporting:", "Setup and maintenance:", "Available Commands:", "Flags:", "Global Flags:", "Examples:"} {
			s = strings.ReplaceAll(s, "\n"+heading, "\n"+r.color("1;38;5;209", heading))
		}
	}

	r.Line(r.Out, strings.TrimSuffix(s, "\n"))
}

// Error prints an actionable error on stderr.
func (r *Renderer) Error(message, next string) {
	mark := r.color("31", "  ✖")
	if r.Plain {
		mark = "x"
	}

	r.Line(r.Err, mark+" "+Clean(message))

	if next != "" {
		r.Line(r.Err, "  "+r.arrow()+" "+Clean(next))
	}
}

// Success prints a successful result on stdout.
func (r *Renderer) Success(message string) {
	mark := r.color("32", "  ✔")
	if r.Plain {
		mark = "[ok]"
	}

	r.Line(r.Out, mark+" "+Clean(message))
}

// Warn prints a warning on stdout.
func (r *Renderer) Warn(message string) {
	mark := r.color("1;33", "  ⚠")
	if r.Plain {
		mark = "[!]"
	}

	r.Line(r.Out, mark+" "+Clean(message))
}

// Command formats a command for inclusion in terminal guidance.
func (r *Renderer) Command(command string) string {
	return r.color("1;36", Clean(command))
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

				line := r.color("35", frames[i%len(frames)]) + " " + p.message + "..."
				if r.width > 0 {
					line = r.row("  " + ansi.Truncate(line, r.width-5, "…"))
				}

				fmt.Fprint(r.Err, "\r"+line)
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

// Progress is a live operation. Finish stops animation and writes its result.
type Progress struct {
	r          *Renderer
	message    string
	stop, done chan struct{}
	once       sync.Once
}

func (p *Progress) Finish(ok bool, result string) {
	p.finish(func() {
		if ok {
			p.r.Success(result)
		} else {
			p.r.Error(result, "")
		}
	})
}

// Cancel removes transient progress when a command renders its own result.
func (p *Progress) Cancel() { p.finish(nil) }

func (p *Progress) finish(render func()) {
	if p == nil || p.r == nil {
		return
	}

	p.once.Do(func() {
		if !p.r.Plain {
			close(p.stop)
			<-p.done
			fmt.Fprint(p.r.Err, "\r\x1b[2K")
		}

		if render != nil {
			render()
		}
	})
}

func (r *Renderer) arrow() string {
	if r.Plain {
		return "->"
	}

	return r.color("2", "→")
}

// Confirm writes a warning and a default-no prompt to stderr.
func (r *Renderer) Confirm(title, action, consequence string) {
	mark := r.color("1;33", "⚠  "+title)

	prompt := r.color("1;35", "?")
	if r.Plain {
		mark = "Warning: " + title
		prompt = "?"
	}

	r.Line(r.Err, "\n  "+mark+"\n\n  "+action+"\n  "+consequence+"\n")
	fmt.Fprint(r.Err, r.input("  "+prompt+" Continue? [y/N] "))
}

func (r *Renderer) Heading(title string) {
	r.Line(r.Out, "\n  "+r.color("1", title)+"\n")
}

func (r *Renderer) Number(n int) string {
	return r.color("2", fmt.Sprintf("%d.", n))
}
