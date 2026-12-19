package main

import (
	"cmp"
	"errors"
	"fmt"
	"io"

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
	root.AddGroup(
		&cobra.Group{ID: "reporting", Title: "Reporting:"},
		&cobra.Group{ID: "management", Title: "Setup and maintenance:"},
	)
	root.SetHelpCommandGroupID("management")
	root.CompletionOptions.DisableDefaultCmd = true
	root.SetVersionTemplate("limpet-agent {{.Version}}\n")
	root.SetArgs(args)
	root.SetOut(stdout)
	root.SetErr(stderr)

	var plain bool
	root.PersistentFlags().BoolVar(&plain, "plain", false, "Disable terminal styling and progress")
	root.SetHelpFunc(func(cmd *cobra.Command, _ []string) {
		renderer := terminal.New(stdout, stderr, plain)
		if cmd == root {
			defer renderer.Frame("limpet  ·  Help")()
		}

		renderer.Help(cmp.Or(cmd.Long, cmd.Short) + "\n\n" + cmd.UsageString())
	})

	var exitCode int

	root.AddCommand(&cobra.Command{
		Use:     "daemon",
		GroupID: "management",
		Short:   "Run the agent in the foreground",
		Long:    "Run the collector until stopped. The installed service starts it automatically.\nUse limpet status to check a running agent.",
		Args:    cobra.NoArgs,
		Run:     func(_ *cobra.Command, _ []string) { runDaemon() },
	}, &cobra.Command{
		Use:     "check-mounts",
		GroupID: "management",
		Short:   "Inspect host paths and socket exposure",
		Long:    "Inspect host paths without enrolling. Exposed host sockets return exit code 1.\nMissing OS-specific paths are informational.",
		Example: "  docker compose run --rm limpet-agent check-mounts",
		Args:    cobra.NoArgs,
		Run: func(_ *cobra.Command, _ []string) {
			ui := terminal.New(stdout, stderr, plain)
			exitCode = checkMounts(ui)
		},
	})

	var asJSON bool

	status := &cobra.Command{
		Use:     "status",
		GroupID: "reporting",
		Short:   "Show reporting state and last upload",
		Args:    cobra.NoArgs,
		Run: func(_ *cobra.Command, _ []string) {
			exitCode = showStatus(socketPath, plain, asJSON, stdout, stderr)
		},
	}
	status.Flags().BoolVar(&asJSON, "json", false, "Output JSON")
	root.AddCommand(status)

	config := &cobra.Command{
		Use:     "config",
		GroupID: "management",
		Short:   "Manage agent settings",
		Args:    cobra.NoArgs,
		RunE:    func(cmd *cobra.Command, _ []string) error { return cmd.Help() },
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
		Example: "  " + asRoot("limpet config set interval 30m") + "\n  " + asRoot("limpet config set server https://api.example.com"),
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
			Use:     name,
			GroupID: "reporting",
			Short:   short,
			Args:    cobra.ExactArgs(0),
			Run: func(cmd *cobra.Command, _ []string) {
				options.serverSet = cmd.Flags().Changed("server")
				exitCode = runOperation(socketPath, cmd.Name(), options, plain, asJSON, stdout, stderr)
			},
		}
		operation.Flags().BoolVar(&asJSON, "json", false, "Output JSON")

		switch name {
		case "down":
			operation.Long = "Pause reporting across restarts and keep this host enrolled.\nResume with " + asRoot("limpet up") + "."
		case "sync":
			operation.Long = "Collect and upload a report now. Use limpet status to check the last upload."
		case "logout":
			operation.GroupID = "management"
			operation.Long = "Revoke this enrollment and remove local credentials. You will need a new token to reconnect.\nTo pause temporarily, use " + asRoot("limpet down") + "."
			operation.Flags().BoolVarP(&options.yes, "yes", "y", false, "Confirm logout without prompting")
		case "up":
			operation.Flags().BoolVarP(&options.yes, "yes", "y", false, "Confirm forced reauthentication without prompting")
		}

		if name == "logout" {
			operation.Flags().BoolVar(&options.localOnly, "local-only", false, "Clear local credentials without revoking the agent on the server")
		}

		if name == "up" {
			operation.Flags().StringVar(&options.server, "server", "", "API URL for enrollment")
			operation.Flags().BoolVar(&options.force, "force-reauth", false, "Revoke the current registration and enroll with a fresh token")

			operation.Example = "  " + asRoot("limpet up") + "\n  " + asRoot("limpet up --server https://api.example.com --token-file /run/secrets/limpet-token")
			operation.SetFlagErrorFunc(func(_ *cobra.Command, _ error) error { return errors.New("invalid up flags") })
			operation.Flags().StringVar(&options.tokenFile, "token-file", "", "Read the enrollment token from a file or - for stdin")
		}

		root.AddCommand(operation)
	}

	cmd, err := root.ExecuteC()
	if err != nil {
		ui := terminal.New(stdout, stderr, plain || asJSON)
		ui.Error(err.Error(), "Run "+cmd.CommandPath()+" --help for usage.")

		return 2
	}

	return exitCode
}
