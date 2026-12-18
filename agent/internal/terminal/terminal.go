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
		if !ok {
			plain = true
			break
		}

		st, e := f.Stat()
		if e != nil || (st.Mode()&os.ModeCharDevice == 0) {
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

// Help prints help text without terminal decoration.
func (r *Renderer) Help(s string) {
	if r == nil {
		return
	}

	if !r.Plain {
		s = strings.Replace(s, "Usage:", r.color("1", "Usage:"), 1)
	}

	fmt.Fprint(r.Out, s)
}

// Error prints an actionable error on stderr.
func (r *Renderer) Error(message, next string) {
	mark := r.color("31", "✖")
	if r.Plain {
		mark = "x"
	}

	fmt.Fprintf(r.Err, "%s %s\n", mark, Clean(message))

	if next != "" {
		fmt.Fprintf(r.Err, "  %s %s\n", r.arrow(), Clean(next))
	}
}

// Success prints a successful result on stdout.
func (r *Renderer) Success(message string) {
	mark := r.color("32", "✔")
	if r.Plain {
		mark = "[ok]"
	}

	fmt.Fprintf(r.Out, "%s %s\n", mark, Clean(message))
}

// Warn prints a warning on stdout.
func (r *Renderer) Warn(message string) {
	mark := r.color("33", "!")
	if r.Plain {
		mark = "[!]"
	}

	fmt.Fprintf(r.Out, "%s %s\n", mark, Clean(message))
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
				fmt.Fprintf(r.Err, "\r%s %s...", frames[i%len(frames)], p.message)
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
	if p == nil || p.r == nil {
		return
	}

	p.once.Do(func() {
		if !p.r.Plain {
			close(p.stop)
			<-p.done
			fmt.Fprint(p.r.Err, "\r\x1b[2K")
		}

		if ok {
			p.r.Success(result)
		} else {
			p.r.Error(result, "")
		}
	})
}

func (r *Renderer) arrow() string {
	if r.Plain {
		return "->"
	}

	return r.color("2", "→")
}
