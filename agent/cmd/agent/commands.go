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
		Short:         "Manage the Limpet host agent",
		Version:       fmt.Sprintf("%s (%s)", version, platform()),
		SilenceUsage:  true,
		SilenceErrors: true,
	}
	root.CompletionOptions.DisableDefaultCmd = true
	root.SetVersionTemplate("limpet-agent {{.Version}}\n")
	root.SetArgs(args)
	root.SetOut(stdout)
	root.SetErr(stderr)

	var plain bool
	root.PersistentFlags().BoolVar(&plain, "plain", false, "Disable terminal styling and progress")
	root.SetHelpFunc(func(cmd *cobra.Command, _ []string) {
		renderer := terminal.New(stdout, stderr, plain)
		defer renderer.Frame(cmd.CommandPath() + "  ·  Help")()

		renderer.Help(cmd.Short + "\n\n" + cmd.UsageString())
	})

	var exitCode int

	root.AddCommand(&cobra.Command{
		Use:   "daemon",
		Short: "Collect and report host facts",
		Args:  cobra.NoArgs,
		Run:   func(_ *cobra.Command, _ []string) { runDaemon() },
	}, &cobra.Command{
		Use:   "check-mounts",
		Short: "Inspect host mounts",
		Args:  cobra.NoArgs,
		Run: func(_ *cobra.Command, _ []string) {
			ui := terminal.New(stdout, stderr, plain)
			defer ui.Frame("limpet check-mounts")()

			var report strings.Builder

			exitCode = checkMounts(&report)
			ui.Line(stdout, strings.TrimSuffix(report.String(), "\n"))
		},
	})

	var asJSON bool

	status := &cobra.Command{
		Use:   "status",
		Short: "Show reporting state and last upload",
		Args:  cobra.NoArgs,
		Run: func(_ *cobra.Command, _ []string) {
			exitCode = showStatus(socketPath, plain, asJSON, stdout, stderr)
		},
	}
	status.Flags().BoolVar(&asJSON, "json", false, "Output JSON")
	root.AddCommand(status)

	config := &cobra.Command{
		Use:   "config",
		Short: "Manage agent settings",
		Args:  cobra.NoArgs,
		RunE:  func(cmd *cobra.Command, _ []string) error { return cmd.Help() },
	}
	show := &cobra.Command{
		Use:   "show",
		Short: "Inspect active settings",
		Args:  cobra.NoArgs,
		Run: func(_ *cobra.Command, _ []string) {
			exitCode = showConfig(socketPath, plain, asJSON, stdout, stderr)
		},
	}
	show.Flags().BoolVar(&asJSON, "json", false, "Output JSON")
	config.AddCommand(show)
	config.AddCommand(&cobra.Command{
		Use:     "set interval DURATION | server URL",
		Short:   "Change the reporting interval or API URL (sudo)",
		Example: "  sudo limpet config set interval 30m\n  sudo limpet config set server https://api.example.com",
		Args: func(cmd *cobra.Command, args []string) error {
			if err := cobra.ExactArgs(2)(cmd, args); err != nil {
				return err
			}

			if args[0] != "interval" && args[0] != "server" {
				return errors.New("expected interval DURATION or server URL")
			}

			return nil
		},
		Run: func(_ *cobra.Command, args []string) {
			if args[0] == "server" {
				exitCode = setServer(socketPath, args[1], plain, stdout, stderr)
				return
			}

			exitCode = setInterval(args[1], plain, stdout, stderr)
		},
	})
	root.AddCommand(config)

	for name, short := range map[string]string{
		"logout": "Revoke credentials and log out (sudo)",
		"down":   "Pause reporting across restarts (sudo)",
		"up":     "Enroll interactively or resume reporting (sudo)",
		"sync":   "Collect and upload now (sudo)",
	} {
		var options operationOptions

		operation := &cobra.Command{
			Use:   name,
			Short: short,
			Args:  cobra.ExactArgs(0),
			Run: func(cmd *cobra.Command, _ []string) {
				options.serverSet = cmd.Flags().Changed("server")
				exitCode = runOperation(socketPath, cmd.Name(), options, plain, asJSON, stdout, stderr)
			},
		}
		operation.Flags().BoolVar(&asJSON, "json", false, "Output JSON")

		if name == "logout" || name == "up" {
			operation.Flags().BoolVarP(&options.yes, "yes", "y", false, "Confirm logout or forced reauthentication without prompting")
		}

		if name == "logout" {
			operation.Flags().BoolVar(&options.localOnly, "local-only", false, "Clear local credentials without revoking the agent on the server")
		}

		if name == "up" {
			operation.Flags().StringVar(&options.server, "server", "", "API URL for enrollment")
			operation.Flags().BoolVar(&options.force, "force-reauth", false, "Revoke the current registration and enroll with a fresh token")

			operation.Example = "  sudo limpet up\n  sudo limpet up --server https://api.example.com --token-file /run/secrets/limpet-token"
			operation.SetFlagErrorFunc(func(_ *cobra.Command, _ error) error { return errors.New("invalid up flags") })
			operation.Flags().StringVar(&options.tokenFile, "token-file", "", "Read the enrollment token from a file or - for stdin")
		}

		root.AddCommand(operation)
	}

	cmd, err := root.ExecuteC()
	if err != nil {
		ui := terminal.New(stdout, stderr, plain || asJSON)
		defer ui.Frame(cmd.CommandPath())()

		ui.Error(err.Error(), "Run "+cmd.CommandPath()+" --help for usage.")

		return 2
	}

	return exitCode
}
