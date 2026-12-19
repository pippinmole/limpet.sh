package main

import (
	"errors"
	"strings"
	"testing"

	tea "charm.land/bubbletea/v2"
	"charm.land/lipgloss/v2"

	"github.com/pippinmole/limpet.sh/agent/internal/control"
)

func TestWizardNavigation(t *testing.T) {
	m := &setupWizard{width: 72}
	m.Init()

	enter := tea.KeyPressMsg{Code: tea.KeyEnter}
	m.update(enter)

	if m.problem == "" || m.step != addressStep {
		t.Fatal("empty address accepted")
	}

	m.update(tea.PasteMsg{Content: "https://api.example.com"})
	m.update(enter)

	if m.step != checkingStep {
		t.Fatal("did not check address")
	}

	m.update(checkedAPI{errors.New("offline")})

	if m.problem != "offline" || m.step != addressStep {
		t.Fatal("failed connection did not allow retry")
	}

	m.update(enter)
	m.update(checkedAPI{})
	m.update(enter)

	if m.problem == "" || m.step != tokenStep {
		t.Fatal("empty token accepted")
	}

	const secret = "dummy_test_token"
	m.update(tea.PasteMsg{Content: secret})

	if m.value != secret {
		t.Fatal("paste failed")
	}

	for _, width := range []int{32, 52, 72} {
		m.update(tea.WindowSizeMsg{Width: width, Height: 24})

		view := m.View().Content
		if strings.Contains(view, secret) {
			t.Fatal("token exposed")
		}

		if lipgloss.Width(view) != width {
			t.Errorf("got width %d want %d", lipgloss.Width(view), width)
		}
	}

	m.update(tea.KeyPressMsg{Code: tea.KeyEsc})

	if m.step != addressStep || m.value != "https://api.example.com" {
		t.Fatal("back did not restore address")
	}

	m.update(enter)
	m.update(checkedAPI{})
	m.update(tea.PasteMsg{Content: secret})
	m.update(enter)

	if m.step != enrollingStep || m.field != nil || m.value != "" {
		t.Fatal("token field retained")
	}

	m.update(enrollmentResult{control.Response{State: "unenrolled", Error: "rejected"}})

	if m.step != tokenStep || m.value != "" || m.problem != "rejected" {
		t.Fatal("cannot retry enrollment")
	}
}

func TestWizardReauthenticationDefaultsToCancel(t *testing.T) {
	m := &setupWizard{force: true, step: checkingStep}
	m.update(checkedAPI{})

	if m.step != confirmStep {
		t.Fatal("missed confirmation")
	}

	m.update(tea.KeyPressMsg{Code: tea.KeyEnter})

	if m.step != finishedStep || m.result.Error == "" {
		t.Fatal("did not cancel")
	}
}

func TestWizardLeavesSummaryToCaller(t *testing.T) {
	m := &setupWizard{width: 72, step: reportStep}
	if view := m.View(); !view.AltScreen || !strings.Contains(view.Content, "First report") {
		t.Fatal("report progress must stay on the temporary screen")
	}

	m.update(control.Response{State: "First report sent"})

	if view := m.View(); !view.AltScreen || view.Content != "" {
		t.Fatal("wizard drew a second summary or switched screens before quitting")
	}
}
