package main

import (
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"github.com/pippinmole/limpet.sh/agent/internal/transport"
)

const maxEnrollmentTokenBytes = 4096

var errAlreadyEnrolled = errors.New("agent is already enrolled")

// loadOrEnroll returns existing credentials from disk, or performs
// one-time enrollment using LIMPET_ENROLLMENT_TOKEN and persists the result.
func loadOrEnroll(client *transport.Client, credPath string) (storedCredentials, error) {
	creds, err := readEnrollmentCredentials(credPath)
	if !errors.Is(err, os.ErrNotExist) {
		return creds, err
	}

	token := os.Getenv("LIMPET_ENROLLMENT_TOKEN")
	if token == "" {
		return storedCredentials{}, fmt.Errorf("no stored credentials at %s and LIMPET_ENROLLMENT_TOKEN not set", credPath)
	}

	return enrollWithToken(client, credPath, token)
}

func readEnrollmentCredentials(path string) (storedCredentials, error) {
	info, err := os.Lstat(path)
	if err != nil {
		return storedCredentials{}, err
	}

	if info.Mode()&os.ModeSymlink != 0 {
		info, err = os.Stat(path)
		if err != nil {
			return storedCredentials{}, fmt.Errorf("cannot access stored credentials at %s", path)
		}
	}

	if !info.Mode().IsRegular() {
		return storedCredentials{}, fmt.Errorf("stored credentials at %s must be a regular file", path)
	}

	creds, ok := loadCredentials(path)
	if !ok {
		return storedCredentials{}, fmt.Errorf("stored credentials at %s are unreadable or invalid", path)
	}

	return creds, nil
}

func enrollWithToken(client *transport.Client, credPath, token string) (storedCredentials, error) {
	_, err := readEnrollmentCredentials(credPath)
	switch {
	case err == nil:
		return storedCredentials{}, errAlreadyEnrolled
	case !errors.Is(err, os.ErrNotExist):
		return storedCredentials{}, err
	}

	// The token is one-time: check the credentials can be saved before
	// spending it, or a read-only container without a data volume would
	// burn the token and then fail on every restart.
	if err := checkWritable(filepath.Dir(credPath)); err != nil {
		return storedCredentials{}, fmt.Errorf("data directory %s is not writable (mount a persistent volume there, e.g. -v limpet-agent-data:%s): %w",
			filepath.Dir(credPath), filepath.Dir(credPath), err)
	}

	hostname, _ := os.Hostname()

	resp, err := client.Enroll(transport.EnrollRequest{
		EnrollmentToken: token, Hostname: hostname, Version: version, Platform: platform(),
	})
	if err != nil {
		// Server and transport errors may include sensitive request data.
		return storedCredentials{}, errors.New("enrollment exchange failed; check the server connection and token validity")
	}

	if resp.AgentID == "" || resp.AgentSecret == "" {
		return storedCredentials{}, errors.New("enrollment server returned incomplete credentials")
	}

	creds := storedCredentials{ServerURL: client.BaseURL, AgentID: resp.AgentID, AgentSecret: resp.AgentSecret}
	if err := saveCredentials(credPath, creds); err != nil {
		return storedCredentials{}, err
	}

	return creds, nil
}

func readToken(path string, stdin io.Reader) (string, error) {
	source := stdin

	if path != "-" {
		// The operator selects the credential file with --token-file.
		f, err := os.Open(path)
		if err != nil {
			return "", errors.New("cannot open enrollment token file")
		}
		defer f.Close()

		source = f
	}

	if source == nil {
		return "", errors.New("cannot read enrollment token from stdin")
	}

	// Allow a trailing CRLF without increasing the maximum token length.
	data, err := io.ReadAll(io.LimitReader(source, maxEnrollmentTokenBytes+3))
	if err != nil {
		return "", errors.New("cannot read enrollment token")
	}

	token := strings.TrimSuffix(string(data), "\n")
	if len(token) < len(data) {
		token = strings.TrimSuffix(token, "\r")
	}

	if err := validateToken(token); err != nil {
		return "", err
	}

	return token, nil
}

func validateToken(token string) error {
	if token == "" || len(token) > maxEnrollmentTokenBytes {
		return errors.New("enrollment token is empty or too long")
	}

	for _, c := range token {
		if (c < 'a' || c > 'z') && (c < 'A' || c > 'Z') && (c < '0' || c > '9') && c != '-' && c != '_' {
			return errors.New("enrollment token contains invalid characters")
		}
	}

	return nil
}

// checkWritable creates and removes a temp file in dir.
func checkWritable(dir string) error {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}

	f, err := os.CreateTemp(dir, ".write-check-*")
	if err != nil {
		return err
	}

	name := f.Name()
	f.Close()

	return os.Remove(name)
}
