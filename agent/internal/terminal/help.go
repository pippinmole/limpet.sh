package terminal

import (
	"fmt"
	"strings"
	"unicode/utf8"

	"github.com/spf13/cobra"
	"github.com/spf13/pflag"
)

// needsRoot ends the summary of a command that only root can run.
const needsRoot = "(sudo)"

type helpRow struct{ name, args, text string }

// Help prints a command's summary, usage, subcommands, flags and examples.
func (r *Renderer) Help(cmd *cobra.Command) {
	w := r.Out
	summary := strings.TrimSpace(strings.TrimSuffix(cmd.Short, needsRoot))

	r.Gap(w)
	fmt.Fprintf(w, "%s%s\n", r.indent(), summary)
	r.usage(cmd)

	groups := []*cobra.Group{{Title: "Commands"}}
	if len(cmd.Groups()) > 0 {
		groups = cmd.Groups()
	}

	sections := make([][]helpRow, len(groups))
	width := 0

	for i, group := range groups {
		sections[i] = commandRows(cmd, group.ID)
		width = max(width, nameWidth(sections[i]))
	}

	for i, group := range groups {
		r.section(group.Title, sections[i], width)
	}

	flags := flagRows(cmd)
	r.section("Flags", flags, nameWidth(flags)+1)

	if cmd.Example != "" {
		r.title("Examples")

		for example := range strings.Lines(cmd.Example) {
			fmt.Fprintf(w, "%s  %s %s\n", r.indent(), r.color(dim, "$"), strings.TrimSpace(example))
		}
	}

	r.Gap(w)
}

func (r *Renderer) title(title string) {
	fmt.Fprintf(r.Out, "\n%s%s\n", r.indent(), r.color(bold, title))
}

func (r *Renderer) usage(cmd *cobra.Command) {
	parent, name := "", cmd.Name()
	if cmd.HasParent() {
		parent = cmd.Parent().CommandPath() + " "
	}

	if strings.HasSuffix(cmd.Short, needsRoot) && !cmd.HasSubCommands() {
		parent = "sudo " + parent
	}

	// A command's own name is what this page is about; a group's is only the way to its subcommands.
	line := parent + r.color(accent, name)
	if cmd.HasSubCommands() {
		line = parent + name + " " + r.color(accent, "<command>")
	}

	if _, args, ok := strings.Cut(cmd.Use, " "); ok {
		line += " " + args
	}

	if len(flagRows(cmd)) > 0 {
		line += " [flags]"
	}

	r.title("Usage")
	fmt.Fprintf(r.Out, "%s  %s %s\n", r.indent(), r.color(dim, "$"), line)
}

func (r *Renderer) section(title string, rows []helpRow, width int) {
	if len(rows) == 0 {
		return
	}

	r.title(title)

	for _, row := range rows {
		text := row.text
		// Dim a closing remark such as "(sudo)".
		if i := strings.LastIndex(text, " ("); i >= 0 && strings.HasSuffix(text, ")") {
			text = text[:i+1] + r.color(dim, text[i+1:])
		}

		name := row.name
		if !strings.HasPrefix(strings.TrimSpace(name), "-") {
			name = r.color(accent, name)
		}

		pad := strings.Repeat(" ", max(0, width-row.width())+3)
		fmt.Fprintf(r.Out, "%s  %s%s%s%s\n", r.indent(), name, row.args, pad, text)
	}
}

func (row helpRow) width() int { return utf8.RuneCountInString(row.name + row.args) }

func nameWidth(rows []helpRow) int {
	width := 0
	for _, row := range rows {
		width = max(width, row.width())
	}

	return width
}

// commandRows lists a command's subcommands in a group. A subcommand that only
// groups others is replaced by them, so "config show" is visible at the top.
func commandRows(cmd *cobra.Command, group string) []helpRow {
	var rows []helpRow

	add := func(prefix string, c *cobra.Command) {
		name, args, ok := strings.Cut(c.Use, " ")
		if ok {
			args = " " + args
		}

		rows = append(rows, helpRow{prefix + name, args, c.Short})
	}

	for _, sub := range cmd.Commands() {
		if !sub.IsAvailableCommand() || sub.Name() == "help" || sub.GroupID != group {
			continue
		}

		if !sub.HasSubCommands() {
			add("", sub)
			continue
		}

		for _, nested := range sub.Commands() {
			add(sub.Name()+" ", nested)
		}
	}

	return rows
}

// flagRows lists a command's own flags. Those every command has are only
// listed at the top.
func flagRows(cmd *cobra.Command) []helpRow {
	var rows []helpRow

	add := func(flag *pflag.Flag) {
		if flag.Hidden || (cmd.HasParent() && flag.Name == "help") {
			return
		}

		short := "    "
		if flag.Shorthand != "" {
			short = "-" + flag.Shorthand + ", "
		}

		value, text := pflag.UnquoteUsage(flag)
		if value != "" {
			value = " " + value
		}

		rows = append(rows, helpRow{short + "--" + flag.Name, value, text})
	}

	cmd.NonInheritedFlags().VisitAll(add)

	return rows
}
