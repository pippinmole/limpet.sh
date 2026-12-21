package webhook

import (
	"fmt"
	"strconv"
	"strings"

	"github.com/pippinmole/limpet.sh/server/internal/notify/render"
	"github.com/pippinmole/limpet.sh/server/internal/reports"
)

func discordFleet(s reports.Snapshot) discordEmbed {
	f := s.Fleet

	card := discordEmbed{Title: s.Schedule.Name, Color: discordBlue}
	switch {
	case f.Severity["critical"] > 0:
		card.Color = discordRed
	case f.Severity["high"] > 0 || len(f.Firing) > 0 || s.Headline.StaleAgents > 0:
		card.Color = discordAmber
	}

	card.Description = fmt.Sprintf("**%d open findings** across %s", s.Headline.TotalOpenFindings, render.EstateSummary(s.Estate))
	if s.Headline.StaleAgents > 0 {
		card.Description += fmt.Sprintf("\n⚠️ Agents not reporting: **%d**", s.Headline.StaleAgents)
	}

	var previous map[string]int
	if s.Changes != nil && len(s.Changes.PreviousSeverity) > 0 {
		previous = s.Changes.PreviousSeverity
		card.Description += "\nChanges since " + s.Changes.PreviousGeneratedAt.UTC().Format("2 Jan 2006, 15:04 UTC")
	}

	for _, level := range []struct{ key, label string }{
		{"critical", "🔴 Critical"},
		{"high", "🟠 High"},
		{"medium", "🟡 Medium"},
		{"low", "🔵 Low"},
		{"negligible", "⚪ Negligible"},
		{"unknown", "❔ Unknown"},
	} {
		count := f.Severity[level.key]

		value := fmt.Sprintf("**%d**", count)
		if prior, ok := previous[level.key]; ok {
			if count == prior {
				value += "  ·  unchanged"
			} else {
				value += fmt.Sprintf("  ·  **%+d**", count-prior)
			}
		}

		card.Fields = append(card.Fields, discordField{Name: level.label, Value: value, Inline: true})
	}

	card.Fields = append(card.Fields, firingAlerts(f.Firing))
	for _, group := range []struct {
		name string
		ids  []string
	}{
		{"Critical CVEs", f.CriticalCVEs}, {"High CVEs", f.HighCVEs},
	} {
		if len(group.ids) > 0 {
			card.Fields = append(card.Fields, discordField{Name: group.name, Value: cveLinks(group.ids)})
		}
	}

	return card
}

func firingAlerts(rules []reports.FiringRule) discordField {
	if len(rules) == 0 {
		return discordField{Name: "Firing alerts", Value: "No alerts firing."}
	}

	var lines []string

	total := 0
	for _, rule := range rules {
		total += rule.Instances

		if len(lines) >= 6 {
			continue
		}

		hosts := "hosts"
		if rule.Hosts == 1 {
			hosts = "host"
		}

		name := strings.Join(strings.Fields(rule.Name), " ")
		name = strings.ReplaceAll(name, "`", "'")
		name = "`" + render.Truncate(name, 80) + "`"
		lines = append(lines, fmt.Sprintf("• %s  ·  %d on %d %s", name, rule.Instances, rule.Hosts, hosts))
	}

	if more := len(rules) - len(lines); more > 0 {
		lines = append(lines, fmt.Sprintf("… and %d more rules", more))
	}

	return discordField{Name: "Firing alerts  ·  " + strconv.Itoa(total), Value: strings.Join(lines, "\n")}
}

// Keep links inside the embed so Discord won't unfurl them. Reserve room
// for the overflow count and never split a link at the field boundary.
func cveLinks(ids []string) string {
	var b strings.Builder

	for i, id := range ids {
		link := fmt.Sprintf("[%s](https://www.cve.org/CVERecord?id=%s)", id, id)
		if b.Len()+len(link) > 970 {
			fmt.Fprintf(&b, " … +%d more", len(ids)-i)
			break
		}

		if i > 0 {
			b.WriteString("  ·  ")
		}

		b.WriteString(link)
	}

	return b.String()
}
