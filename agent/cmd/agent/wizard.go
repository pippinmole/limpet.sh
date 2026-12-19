package main

import (
	"os"
	"strings"

	"charm.land/bubbles/v2/spinner"
	tea "charm.land/bubbletea/v2"
	"charm.land/huh/v2"
	"charm.land/lipgloss/v2"

	"github.com/pippinmole/limpet.sh/agent/internal/control"
	"github.com/pippinmole/limpet.sh/agent/internal/terminal"
)

func useWizard(ui *terminal.Renderer, options operationOptions) bool {
	return !ui.Plain && options.tokenFile == "" && canPromptForToken(os.Stdin, ui.Err)
}

type setupStep int

const (
	addressStep setupStep = iota
	checkingStep
	confirmStep
	tokenStep
	enrollingStep
	reportStep
	finishedStep
)

type setupWizard struct {
	backend             upBackend
	path, server, saved string
	force, yes          bool
	step                setupStep
	width, height       int
	field               *huh.Input
	value, problem      string
	spinner             spinner.Model
	result              control.Response
}

func (b upBackend) wizard(path string, ui *terminal.Renderer, server, saved string, force, yes bool) control.Response {
	m := &setupWizard{backend: b, path: path, server: server, saved: saved, force: force, yes: yes, width: 72, spinner: spinner.New(spinner.WithSpinner(spinner.Dot))}

	_, err := tea.NewProgram(m, tea.WithOutput(ui.Err), tea.WithInput(os.Stdin)).Run()
	if err != nil {
		return control.Response{Error: "could not run setup", Hint: "Retry with sudo limpet up --plain"}
	}

	return m.result
}

func (m *setupWizard) Init() tea.Cmd {
	if m.server != "" {
		return m.check()
	}

	return m.edit(addressStep, "")
}

func (m *setupWizard) edit(step setupStep, problem string) tea.Cmd {
	m.step, m.problem, m.value = step, problem, ""
	field := huh.NewInput().Prompt("")
	field.WithTheme(huh.ThemeFunc(func(dark bool) *huh.Styles {
		theme := huh.ThemeCharm(dark)
		theme.Focused.Base = lipgloss.NewStyle()
		theme.Focused.TextInput.Cursor = lipgloss.NewStyle().Foreground(lipgloss.Color("209"))

		return theme
	}))

	if step == addressStep {
		m.value = m.server

		field.Placeholder("https://api.example.com").CharLimit(513).Validate(func(s string) error { _, err := parseServer(strings.TrimSpace(s)); return err })
	} else {
		field.EchoMode(huh.EchoModePassword).CharLimit(maxEnrollmentTokenBytes + 1).Validate(validateToken)
	}

	field.Value(&m.value).WithKeyMap(huh.NewDefaultKeyMap()).WithWidth(m.width - 10)
	m.field = field

	return field.Focus()
}

type (
	checkedAPI       struct{ err error }
	enrollmentResult struct{ control.Response }
)

func (m *setupWizard) check() tea.Cmd {
	m.step, m.field, m.problem = checkingStep, nil, ""
	server := m.server

	return tea.Batch(m.spinner.Tick, func() tea.Msg { return checkedAPI{m.backend.check(server)} })
}

func (m *setupWizard) submit() tea.Cmd {
	token, server := m.value, m.server
	m.value, m.field, m.step, m.problem = "", nil, enrollingStep, ""

	return tea.Batch(m.spinner.Tick, func() tea.Msg {
		if server != m.saved {
			if err := m.backend.save(m.path, server); err != nil {
				return enrollmentResult{control.Response{Error: err.Error()}}
			}
		}

		return enrollmentResult{m.backend.submit(m.path, token, server, m.force)}
	})
}

func (m *setupWizard) finish(result control.Response) tea.Cmd {
	m.value, m.field, m.step, m.result = "", nil, finishedStep, result
	return tea.Quit
}

func (m *setupWizard) Update(msg tea.Msg) (tea.Model, tea.Cmd) {
	cmd := m.update(msg)
	return m, cmd
}

func (m *setupWizard) update(msg tea.Msg) tea.Cmd {
	if m.step == finishedStep {
		return nil
	}

	switch v := msg.(type) {
	case tea.WindowSizeMsg:
		m.height = v.Height
		if v.Width > 0 {
			m.width = min(72, max(16, v.Width))
		}

		if m.field != nil {
			m.field.WithWidth(m.width - 10)
		}
	case spinner.TickMsg:
		if m.step == checkingStep || m.step == enrollingStep || m.step == reportStep {
			var cmd tea.Cmd

			m.spinner, cmd = m.spinner.Update(v)

			return cmd
		}
	case checkedAPI:
		if v.err != nil {
			if m.force {
				return m.finish(control.Response{Error: v.err.Error(), Hint: "Check limpet status and retry when the API is available."})
			}

			return m.edit(addressStep, v.err.Error())
		}

		if m.force && !m.yes {
			m.step = confirmStep
			return nil
		}

		return m.edit(tokenStep, "")
	case enrollmentResult:
		if v.Error != "" {
			if v.State == "unenrolled" && !m.force {
				m.saved = m.server
				return m.edit(tokenStep, v.Error)
			}

			return m.finish(v.Response)
		}

		m.step = reportStep

		return func() tea.Msg { return m.backend.waitForReport(m.path) }
	case control.Response:
		if v.Error != "" && v.Hint == "" {
			v.Hint = "Run limpet status to check the agent."
		}

		return m.finish(v)
	case tea.KeyPressMsg:
		return m.key(v)
	}

	if m.field != nil {
		_, cmd := m.field.Update(msg)
		return cmd
	}

	return nil
}

func (m *setupWizard) key(key tea.KeyPressMsg) tea.Cmd {
	k := key.String()
	if k == "ctrl+c" || k == "ctrl+d" {
		// Saving the server may be restarting the daemon. Let it finish.
		if m.step == enrollingStep {
			return nil
		}

		if m.step == reportStep {
			return m.finish(control.Response{Error: "Stopped waiting for the first report", Hint: "Run limpet status to check the agent."})
		}

		return m.finish(control.Response{Error: "enrollment canceled"})
	}

	if m.step == confirmStep {
		switch k {
		case "y", "Y":
			return m.edit(tokenStep, "")
		case "esc", "n", "N", "enter":
			return m.finish(control.Response{Error: "logout canceled"})
		}

		return nil
	}

	if m.field == nil {
		return nil
	}

	if k == "esc" && m.step == tokenStep && !m.force {
		return m.edit(addressStep, "")
	}

	_, cmd := m.field.Update(key)
	m.problem = ""

	if k != "enter" {
		return cmd
	}

	if err := m.field.Error(); err != nil {
		m.problem = err.Error()
		return nil
	}

	if m.step == addressStep {
		server, err := parseServer(strings.TrimSpace(m.value))
		if err != nil {
			m.problem = err.Error()
			return nil
		}

		m.server = server

		return m.check()
	}

	if err := validateToken(m.value); err != nil {
		m.problem = err.Error()
		return nil
	}

	return m.submit()
}

func (m *setupWizard) View() tea.View {
	// Keep transient steps off the shell's scrollback, including the last
	// redraw before Quit. The caller prints the result on the restored screen.
	view := tea.NewView("")

	view.AltScreen = true
	if m.step != finishedStep {
		view.Content = m.panel()
	}

	return view
}

func (m *setupWizard) panel() string {
	accent := lipgloss.NewStyle().Bold(true).Foreground(lipgloss.Color("209"))
	green := lipgloss.NewStyle().Foreground(lipgloss.Color("42"))
	cyan := lipgloss.NewStyle().Bold(true).Foreground(lipgloss.Color("6"))
	muted := lipgloss.NewStyle().Foreground(lipgloss.Color("245"))
	bold := lipgloss.NewStyle().Bold(true)
	labels := []string{"Connection", "Enrollment", "First report"}
	sep := "  ───  "

	if m.width < 58 {
		labels = []string{"API", "Token", "Report"}
		sep = "  "
	}

	current := 0
	if m.step >= confirmStep {
		current++
	}

	if m.step == reportStep {
		current++
	}

	for i, label := range labels {
		switch {
		case i < current:
			labels[i] = green.Render("✓ " + label)
		case i == current:
			labels[i] = accent.Render("● " + label)
		default:
			labels[i] = muted.Render("○ " + label)
		}
	}

	steps := strings.Join(labels, muted.Render(sep))
	title, detail, help := "", "", cyan.Render("ctrl+c")+" Cancel"

	switch m.step {
	case addressStep:
		title = "Limpet API URL"
		detail = "Enter the API address for your Limpet installation."
	case checkingStep:
		title = "Checking API connection"
	case confirmStep:
		title = "Replace this enrollment?"
		detail = "This revokes the current registration. If enrollment fails, this host stays logged out."
		help = cyan.Render("y") + " Replace    " + cyan.Render("enter") + " Cancel"
	case tokenStep:
		title = "Enrollment token"

		detail = "Generate a one-time token in your dashboard.\n" + cyan.Render("Limpets → Install a limpet")
		if !m.force {
			help = cyan.Render("esc") + " Back    " + help
		}
	case enrollingStep:
		title = "Enrolling this host"
	case reportStep:
		title = "Collecting and uploading the first report"
	}

	if m.step != addressStep {
		detail = cyan.Render(terminal.Clean(m.server)) + "\n" + detail
	}

	if m.field != nil {
		help = cyan.Render("enter") + " Continue    " + help
		box := lipgloss.NewStyle().Border(lipgloss.RoundedBorder()).BorderForeground(lipgloss.Color("209")).Padding(0, 1).Width(m.width - 6)
		detail += "\n\n" + box.Render(m.field.View())
	} else if m.step != confirmStep {
		title = accent.Render(m.spinner.View()) + " " + title
		switch m.step {
		case enrollingStep:
			help = "Waiting for the agent…"
		case reportStep:
			help = cyan.Render("ctrl+c") + " Stop waiting"
		}
	}

	if m.problem != "" {
		detail += "\n" + lipgloss.NewStyle().Foreground(lipgloss.Color("203")).Render("✖ "+terminal.Clean(m.problem))
	}

	content := steps + "\n\n" + bold.Render(title) + "\n" + detail + "\n\n" + help

	pad := 1
	if m.height > 0 && m.height <= 25 {
		pad = 0
	}

	body := lipgloss.NewStyle().Width(m.width-2).Padding(pad, 2).Render(content)

	return terminal.Panel("limpet up", body, m.width)
}
