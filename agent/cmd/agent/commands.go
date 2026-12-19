package main

import (
	"fmt"
	"io"

	"github.com/spf13/cobra"
)

func dispatch(args []string, stdout, stderr io.Writer) int {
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
		Run:   func(_ *cobra.Command, _ []string) { exitCode = checkMounts(stdout) },
	})

	cmd, err := root.ExecuteC()
	if err != nil {
		fmt.Fprintf(stderr, "%v\nRun %s --help for usage.\n", err, cmd.CommandPath())
		return 2
	}

	return exitCode
}
