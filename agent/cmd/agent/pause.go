package main

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
)

const pauseMarker = "paused"

// loadPaused uses the presence of a regular file to distinguish paused agents.
// Agents enrolled before pause support have no marker and remain active.
func loadPaused(dataDir string) (bool, error) {
	path := filepath.Join(dataDir, pauseMarker)

	info, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) {
		return false, nil
	}

	if err != nil {
		return false, err
	}

	if !info.Mode().IsRegular() {
		return false, fmt.Errorf("pause marker %s is not a regular file", path)
	}

	return true, nil
}

func savePaused(dataDir string, paused bool) error {
	path := filepath.Join(dataDir, pauseMarker)
	if paused {
		if err := os.MkdirAll(dataDir, 0o700); err != nil {
			return err
		}

		if err := createPauseMarker(dataDir, path); err != nil {
			return err
		}
	} else {
		exists, err := loadPaused(dataDir)
		if err != nil || !exists {
			return err
		}

		if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
	}

	// Persist the directory entry where directory fsync is supported.
	if dir, err := os.Open(dataDir); err == nil {
		_ = dir.Sync()
		_ = dir.Close()
	}

	return nil
}

func createPauseMarker(dataDir, path string) error {
	file, err := os.CreateTemp(dataDir, ".paused-*.tmp")
	if err != nil {
		return err
	}
	defer func() { _ = os.Remove(file.Name()) }()

	if err := file.Sync(); err != nil {
		_ = file.Close()
		return err
	}

	if err := file.Close(); err != nil {
		return err
	}

	return os.Rename(file.Name(), path)
}
