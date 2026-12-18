package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestPersistPauseState(t *testing.T) {
	dataDir := filepath.Join(t.TempDir(), "limpet")
	marker := filepath.Join(dataDir, pauseMarker)

	for _, want := range []bool{false, true, true, false, false} {
		if err := savePaused(dataDir, want); err != nil {
			t.Fatalf("savePaused(%t): %v", want, err)
		}

		got, err := loadPaused(dataDir)
		if err != nil || got != want {
			t.Fatalf("loadPaused = %t, %v; want %t, nil", got, err, want)
		}

		if want {
			info, err := os.Stat(marker)
			if err != nil {
				t.Fatal(err)
			}

			if got := info.Mode().Perm(); got != 0o600 {
				t.Errorf("pause marker mode = %o; want 600", got)
			}
		}
	}

	entries, err := os.ReadDir(dataDir)
	if err != nil {
		t.Fatal(err)
	}

	if len(entries) != 0 {
		t.Errorf("files left behind after resume: %v", entries)
	}
}

func TestLoadPauseRejectsDirectory(t *testing.T) {
	dataDir := t.TempDir()
	if err := os.Mkdir(filepath.Join(dataDir, pauseMarker), 0o700); err != nil {
		t.Fatal(err)
	}

	if _, err := loadPaused(dataDir); err == nil {
		t.Fatal("loadPaused accepted a directory as the marker")
	}

	if err := savePaused(dataDir, false); err == nil {
		t.Fatal("savePaused removed a directory in place of a marker")
	}
}
