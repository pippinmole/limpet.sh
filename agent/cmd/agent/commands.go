package main

import (
	"errors"
	"fmt"
	"io"
	"strings"

	"github.com/spf13/cobra"

	"github.com/pippinmole/limpet.sh/agent/internal/control"
	"github.com/pippinmole/limpet.sh/agent/internal/terminal"
)

func dispatch(args []string, stdout, stderr io.Writer) int {
	return dispatchAt(control.SocketPath, args, stdout, stderr)
}

func dispatchAt(socketPath string, args []string, stdout, stderr io.Writer) int {
	// Preserve the original agent's single-dash version flag.
	if len(args) == 1 && args[0] == "-version" {
		args = []string{"--version"}
	}

	root := &cobra.Command{
		Use:           "limpet",
		Short:         "Manage the Limpet agent on this host",
		Example:       "  limpet status\n  sudo limpet config set interval 30m",
		Version:       fmt.Sprintf("%s (%s)", version, platform()),
		SilenceUsage:  true,
		SilenceErrors: true,
		Args:          knownCommand,
		RunE:          showHelp,
	}
	root.CompletionOptions.DisableDefaultCmd = true
	root.SetVersionTemplate("limpet-agent {{.Version}}\n")
	root.SetArgs(args)
	root.SetOut(stdout)
	root.SetErr(stderr)
	root.AddGroup(
		&cobra.Group{ID: "reporting", Title: "Reporting"},
		&cobra.Group{ID: "settings", Title: "Settings"},
		&cobra.Group{ID: "advanced", Title: "Advanced"},
	)

	cobra.EnableCommandSorting = false // help lists the everyday commands first

	var plain bool

	root.Flags().BoolP("help", "h", false, "Show help for a command")
	root.Flags().BoolP("version", "v", false, "Show the version")
	root.PersistentFlags().BoolVar(&plain, "plain", false, "Turn off colors and progress")
	root.SetHelpFunc(func(cmd *cobra.Command, _ []string) {
		terminal.New(stdout, stderr, plain).Help(cmd)
	})

	var (
		exitCode int
		asJSON   bool
	)

	status := &cobra.Command{
		Use:     "status",
		Short:   "Show reporting state and last upload",
		GroupID: "reporting",
		Args:    noArguments,
		Run: func(_ *cobra.Command, _ []string) {
			exitCode = showStatus(socketPath, plain, asJSON, stdout, stderr)
		},
	}
	status.Flags().BoolVar(&asJSON, "json", false, "Output JSON")
	root.AddCommand(status)

	for _, op := range []struct{ name, group, short string }{
		{"sync", "reporting", "Collect and upload now (sudo)"},
		{"up", "reporting", "Enroll this host or resume reporting (sudo)"},
		{"down", "reporting", "Pause reporting, even across restarts (sudo)"},
		{"logout", "settings", "Revoke credentials and log out (sudo)"},
	} {
		if op.name == "logout" {
			root.AddCommand(configCommand(socketPath, &plain, &asJSON, &exitCode, stdout, stderr))
		}

		var options operationOptions

		operation := &cobra.Command{
			Use:     op.name,
			Short:   op.short,
			GroupID: op.group,
			Args:    noArguments,
			Run: func(cmd *cobra.Command, _ []string) {
				options.serverSet = cmd.Flags().Changed("server")
				exitCode = runOperation(socketPath, cmd.Name(), options, plain, asJSON, stdout, stderr)
			},
		}
		operation.Flags().SortFlags = false

		switch op.name {
		case "logout":
			operation.Flags().BoolVar(&options.localOnly, "local-only", false, "Clear local credentials without revoking the agent on the server")
			operation.Flags().BoolVarP(&options.yes, "yes", "y", false, "Skip the confirmation")
		case "up":
			operation.Example = "  sudo limpet up\n  sudo limpet up --server https://api.example.com --token-file /run/secrets/limpet-token"
			operation.SetFlagErrorFunc(func(_ *cobra.Command, _ error) error { return errors.New("invalid up flags") })
			operation.Flags().StringVar(&options.server, "server", "", "API `URL` to enroll with")
			operation.Flags().StringVar(&options.tokenFile, "token-file", "", "Read the enrollment token from `PATH`, or - for stdin")
			operation.Flags().BoolVar(&options.force, "force-reauth", false, "Revoke this registration and enroll with a new token")
			operation.Flags().BoolVarP(&options.yes, "yes", "y", false, "Skip the --force-reauth confirmation")
		}

		operation.Flags().BoolVar(&asJSON, "json", false, "Output JSON")
		root.AddCommand(operation)
	}

	root.AddCommand(&cobra.Command{
		Use:     "check-mounts",
		Short:   "Inspect host mounts",
		GroupID: "advanced",
		Args:    noArguments,
		Run:     func(_ *cobra.Command, _ []string) { exitCode = checkMounts(terminal.New(stdout, stderr, plain)) },
	}, &cobra.Command{
		Use:     "daemon",
		Short:   "Run the agent (started by systemd)",
		GroupID: "advanced",
		Args:    noArguments,
		Run:     func(_ *cobra.Command, _ []string) { runDaemon() },
	})

	cmd, err := root.ExecuteC()
	if err != nil {
		ui := terminal.New(stdout, stderr, plain)
		ui.Gap(stderr)
		ui.Error(err.Error(), "", cmd.CommandPath()+" --help")
		ui.Gap(stderr)

		return 2
	}

	return exitCode
}

func configCommand(socketPath string, plain, asJSON *bool, exitCode *int, stdout, stderr io.Writer) *cobra.Command {
	config := &cobra.Command{
		Use:     "config",
		Short:   "Manage agent settings",
		Example: "  sudo limpet config set interval 30m\n  sudo limpet config set server https://api.example.com",
		GroupID: "settings",
		Args:    knownCommand,
		RunE:    showHelp,
	}
	show := &cobra.Command{
		Use:   "show",
		Short: "Show active settings",
		Args:  noArguments,
		Run: func(_ *cobra.Command, _ []string) {
			*exitCode = showConfig(socketPath, *plain, *asJSON, stdout, stderr)
		},
	}
	show.Flags().BoolVar(asJSON, "json", false, "Output JSON")

	set := &cobra.Command{
		Use:     "set",
		Short:   "Change the interval or API URL (sudo)",
		Example: config.Example,
		Args: func(cmd *cobra.Command, args []string) error {
			if len(args) == 0 {
				return errors.New("choose a setting: interval or server")
			}

			return knownCommand(cmd, args)
		},
		RunE: showHelp,
	}
	set.AddCommand(&cobra.Command{
		Use:     "interval DURATION",
		Short:   "Change how often this host reports (sudo)",
		Example: "  sudo limpet config set interval 30m",
		Args:    oneArgument("a duration, such as 30m"),
		Run: func(_ *cobra.Command, args []string) {
			*exitCode = setInterval(args[0], *plain, stdout, stderr)
		},
	}, &cobra.Command{
		Use:     "server URL",
		Short:   "Change the API URL while logged out (sudo)",
		Example: "  sudo limpet config set server https://api.example.com",
		Args:    oneArgument("a URL, such as https://api.example.com"),
		Run: func(_ *cobra.Command, args []string) {
			*exitCode = setServer(socketPath, args[0], *plain, stdout, stderr)
		},
	})
	config.AddCommand(show, set)

	return config
}

func showHelp(cmd *cobra.Command, _ []string) error { return cmd.Help() }

// knownCommand rejects an argument to a command that only has subcommands.
func knownCommand(cmd *cobra.Command, args []string) error {
	if len(args) == 0 {
		return nil
	}

	cmd.SuggestionsMinimumDistance = 2
	message := fmt.Sprintf("unknown command %q", args[0])

	if similar := cmd.SuggestionsFor(args[0]); len(similar) > 0 {
		message += ". Did you mean " + strings.Join(similar, " or ") + "?"
	}

	return errors.New(message)
}

// The arguments are not repeated in these errors: one may be a misplaced secret.
func noArguments(cmd *cobra.Command, args []string) error {
	if len(args) > 0 {
		return errors.New("unexpected argument after " + cmd.CommandPath())
	}

	return nil
}

func oneArgument(what string) cobra.PositionalArgs {
	return func(_ *cobra.Command, args []string) error {
		if len(args) != 1 {
			return errors.New("expected " + what)
		}

		return nil
	}
}
