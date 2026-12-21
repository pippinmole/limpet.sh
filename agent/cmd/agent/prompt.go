package main

import (
	"bufio"
	"errors"
	"fmt"
	"io"
	"os"

	"golang.org/x/term"

	"github.com/pippinmole/limpet.sh/agent/internal/terminal"
)

// maxStars keeps the masked token on one line of an 80-column terminal, where
// a backspace can erase it. A token from the dashboard is shorter.
const maxStars = 48

func canPromptForToken(stdin *os.File, stderr io.Writer) bool {
	output, ok := stderr.(*os.File)

	return ok && term.IsTerminal(int(stdin.Fd())) && term.IsTerminal(int(output.Fd()))
}

func promptForToken(stdin *os.File, ui *terminal.Renderer) (token string, err error) {
	fd := int(stdin.Fd())

	// In raw mode Ctrl-C arrives as a byte, so we can restore the terminal
	// before returning without leaving the shell with echo disabled.
	state, err := term.MakeRaw(fd)
	if err != nil {
		return "", errors.New("cannot secure the terminal for enrollment")
	}

	defer func() {
		if restoreErr := term.Restore(fd, state); restoreErr != nil {
			token = ""
			err = errors.New("cannot restore the terminal after enrollment prompt")
		}

		fmt.Fprintln(ui.Err)
	}()

	if err := ui.Ask("Enrollment token", ""); err != nil {
		return "", errors.New("cannot display enrollment prompt")
	}

	return readPromptToken(stdin, ui.Err)
}

// readPromptToken reads a token up to Enter, writing a star to echo for each
// character so a paste is visible without revealing it.
func readPromptToken(input io.Reader, echo io.Writer) (string, error) {
	reader := bufio.NewReader(input)

	var data [maxEnrollmentTokenBytes]byte
	defer clear(data[:])

	length := 0

	for {
		char, err := reader.ReadByte()
		if err != nil {
			return "", errors.New("cannot read enrollment token")
		}

		switch char {
		case '\r', '\n':
			if length > len(data) {
				return "", errors.New("enrollment token is empty or too long")
			}

			token := string(data[:length])
			if err := validateToken(token); err != nil {
				return "", err
			}

			return token, nil
		case 3, 4: // Ctrl-C, Ctrl-D
			return "", errors.New("enrollment canceled")
		case '\b', 127:
			if length > 0 {
				length--

				if length < maxStars {
					fmt.Fprint(echo, "\b \b")
				}
			}
		default:
			// Consume through Enter even for an oversized paste. The
			// terminal must not hand unconsumed token bytes to the shell.
			if length < len(data) {
				data[length] = char
			}

			if length < maxStars {
				fmt.Fprint(echo, "*")
			}

			length++
		}
	}
}
