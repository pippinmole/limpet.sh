// Package sealed protects individual notification channel values at rest.
// The web app uses the same AES-256-GCM format and workspace binding.
package sealed

import (
	"crypto/aes"
	"crypto/cipher"
	"encoding/base64"
	"errors"
	"strings"
)

const prefix = "sealed:v1:"

type Sealer struct{ current, previous cipher.AEAD }

var errMissing = errors.New("LIMPET_SECRETS_KEY is not set")

// New returns a nil, pass-through sealer on installs without keys.
func New(key, previous string) (*Sealer, error) {
	if key == "" {
		if previous != "" {
			return nil, errMissing
		}

		return nil, nil
	}

	s := &Sealer{}

	var err error

	s.current, err = parse(key)
	if err != nil {
		return nil, err
	}

	if previous != "" {
		s.previous, err = parse(previous)
		if err != nil {
			return nil, err
		}
	}

	return s, nil
}

func parse(value string) (cipher.AEAD, error) {
	key, err := base64.StdEncoding.Strict().DecodeString(value)
	if err != nil || len(key) != 32 || base64.StdEncoding.EncodeToString(key) != value {
		return nil, errors.New("expected a 32-byte key encoded in base64")
	}

	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}

	return cipher.NewGCMWithRandomNonce(block)
}

func (s *Sealer) Seal(plain, workspaceID string) (string, error) {
	if s == nil {
		return plain, nil
	}

	data := s.current.Seal(nil, nil, []byte(plain), []byte(workspaceID)) //nolint:gosec // NewGCMWithRandomNonce makes its own nonce and requires nil

	return prefix + base64.StdEncoding.EncodeToString(data), nil
}

func (s *Sealer) Open(value, workspaceID string) (string, error) {
	plain, _, err := s.decode(value, workspaceID)
	return plain, err
}

// Rotate upgrades plaintext or values protected by the previous key.
// Returning current ciphertext unchanged makes worker startup idempotent.
func (s *Sealer) Rotate(value, workspaceID string) (string, error) {
	plain, current, err := s.decode(value, workspaceID)
	if err != nil || current {
		return value, err
	}

	return s.Seal(plain, workspaceID)
}

func (s *Sealer) decode(value, workspaceID string) (string, bool, error) {
	body, ok := strings.CutPrefix(value, prefix)
	if !ok {
		return value, false, nil
	}

	if s == nil {
		return "", false, errMissing
	}

	data, err := base64.StdEncoding.DecodeString(body)
	if err == nil {
		for i, key := range []cipher.AEAD{s.current, s.previous} {
			if key == nil {
				continue
			}

			if plain, err := key.Open(nil, nil, data, []byte(workspaceID)); err == nil {
				return string(plain), i == 0, nil
			}
		}
	}

	return "", false, errors.New("cannot decrypt channel value")
}
