package main

import (
	"io"
	"os"
	"strings"
	"testing"
)

func TestReadPromptToken(t *testing.T) {
	t.Parallel()

	maxToken := strings.Repeat("a", maxEnrollmentTokenBytes)

	tests := []struct {
		name    string
		input   string
		want    string
		wantErr string
	}{
		{name: "enter", input: "abc_123-XYZ\r", want: "abc_123-XYZ"},
		{name: "newline", input: "abc\n", want: "abc"},
		{name: "backspace", input: "abc\x7fd\r", want: "abd"},
		{name: "maximum length", input: maxToken + "\r", want: maxToken},
		{name: "corrected length", input: maxToken + "b\b\r", want: maxToken},
		{name: "too long", input: maxToken + "b\r", wantErr: "enrollment token is empty or too long"},
		{name: "empty", input: "\r", wantErr: "enrollment token is empty or too long"},
		{name: "invalid", input: "invalid token\r", wantErr: "enrollment token contains invalid characters"},
		{name: "interrupt", input: "abc\x03\r", wantErr: "enrollment canceled"},
		{name: "end of input", input: "\x04", wantErr: "enrollment canceled"},
		{name: "unterminated", input: "abc", wantErr: "cannot read enrollment token"},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()

			got, err := readPromptToken(strings.NewReader(tt.input), io.Discard)
			if tt.wantErr != "" {
				if err == nil || err.Error() != tt.wantErr || got != "" {
					t.Fatalf("got token length %d and error %v, want no token and %q", len(got), err, tt.wantErr)
				}

				return
			}

			if err != nil || got != tt.want {
				t.Fatalf("got token length %d and error %v, want valid token length %d", len(got), err, len(tt.want))
			}
		})
	}
}

func TestReadPromptTokenEchoesStars(t *testing.T) {
	t.Parallel()

	const erase = "\b \b"

	full := strings.Repeat("*", maxStars)

	for input, want := range map[string]string{
		"abc\r":           "***",
		"abc\x7fd\r":      "***" + erase + "*",
		"\x7fa\r":         "*", // nothing to erase, so the prompt stays
		"secret\x03":      "******",
		"invalid token\r": "*************",
		strings.Repeat("a", maxStars+2) + "\b\b\r":   full, // the line shows all it can until the end is reached
		strings.Repeat("a", maxStars+2) + "\b\b\b\r": full + erase,
	} {
		var echo strings.Builder

		_, _ = readPromptToken(strings.NewReader(input), &echo)

		if echo.String() != want {
			t.Errorf("%q: echoed %q, want %q", input, echo.String(), want)
		}
	}
}

func TestCanPromptForTokenRejectsRedirectedStreams(t *testing.T) {
	t.Parallel()

	reader, writer, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	defer reader.Close()
	defer writer.Close()

	if canPromptForToken(reader, writer) {
		t.Error("prompt enabled on pipes")
	}

	if canPromptForToken(os.Stdin, io.Discard) {
		t.Error("prompt enabled without terminal output")
	}
}
