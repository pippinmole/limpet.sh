// Discord incoming webhooks use the same guarded POST and retry handling
// as generic webhooks, with a different schema and payload.
package webhook

import (
	"fmt"
	"net/url"
	"regexp"
	"strings"
	"time"

	"github.com/pippinmole/limpet.sh/server/internal/netguard"
	"github.com/pippinmole/limpet.sh/server/internal/notify"
	"github.com/pippinmole/limpet.sh/server/internal/notify/render"
	"github.com/pippinmole/limpet.sh/server/internal/reports"
)

func NewDiscord(g *netguard.Guard) *Notifier {
	w := New(g)
	w.discord = true

	return w
}

func discordSpec() notify.Spec {
	return notify.Spec{
		Type: "discord", Label: "Discord",
		Description: "Post alerts and scheduled reports to a Discord text channel.",
		Fields: []notify.Field{{
			Key: "url", Label: "Webhook URL", Type: notify.FieldSecret, Secret: true, Required: true, MaxLength: 2048,
			Placeholder: "https://discord.com/api/webhooks/…",
			Help:        "In Discord, open Edit Channel → Integrations → Webhooks. Create a webhook and copy its URL here.",
		}},
	}
}

var discordPath = regexp.MustCompile(`^/api/(v\d+/)?webhooks/\d+/[A-Za-z0-9_-]+/?$`)

func isDiscordURL(raw string) bool {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.User != nil || u.Fragment != "" || !discordPath.MatchString(u.EscapedPath()) {
		return false
	}

	switch strings.ToLower(u.Host) {
	case "discord.com", "discordapp.com", "canary.discord.com", "ptb.discord.com":
		return true
	}

	return false
}

type discordPayload struct {
	Embeds          []discordEmbed `json:"embeds"`
	AllowedMentions struct {
		Parse []string `json:"parse"`
	} `json:"allowed_mentions"`
}

type discordEmbed struct {
	Author struct {
		Name string `json:"name"`
	} `json:"author"`
	Title       string         `json:"title"`
	URL         string         `json:"url,omitempty"`
	Description string         `json:"description,omitempty"`
	Color       int            `json:"color"`
	Fields      []discordField `json:"fields,omitempty"`
	Footer      *discordFooter `json:"footer,omitempty"`
	Timestamp   string         `json:"timestamp,omitempty"`
}

type discordFooter struct {
	Text string `json:"text"`
}

type discordField struct {
	Name   string `json:"name"`
	Value  string `json:"value"`
	Inline bool   `json:"inline"`
}

const (
	discordBlue  = 0x5865F2
	discordGreen = 0x22C58B
	discordAmber = 0xF5A524
	discordRed   = 0xED4245
)

func discordMessage(n notify.Notification) discordPayload {
	card := discordEmbed{Title: n.Summary, Color: discordBlue}
	label := "Alerts"
	at := n.CreatedAt

	switch {
	case n.Kind == notify.KindTest:
		label = "Test notification"
		card.Color = discordGreen
		card.Title = "Discord connected"
		card.Description = "Alerts and scheduled reports will arrive in this channel."
	case n.Kind == notify.KindReport:
		label = "Security report"

		card.Description = "The report is no longer available."
		if n.Report != nil && n.Report.Snapshot != nil {
			card = discordReport(*n.Report.Snapshot)
			card.URL = n.Report.URL
			at = n.Report.Snapshot.GeneratedAt
		}
	case len(n.Events) == 1:
		e := n.Events[0]

		card.Title, card.URL = render.Title(e), e.URL
		if body := render.Body(e); body != card.Title {
			card.Description = body
		}

		label, card.Color = "Alert firing", discordAmber

		switch {
		case render.Resolved(e):
			label, card.Color = "Resolved", discordGreen
			card.Title = strings.TrimPrefix(card.Title, "Resolved: ")
		case e.Finding != nil && render.IsKEVOrCritical(e.Finding):
			label, card.Color = "Critical alert", discordRed
			if e.Finding.KEV {
				label = "Known exploited vulnerability"
			}
		}
	default:
		card.Description = render.List(n.Events, 10)
		card.URL = render.CommonURL(n.Events, n.OrgURL)
	}

	if n.Kind == notify.KindDigest {
		if len(n.Events) == 1 {
			label = "Digest  •  " + label
		} else {
			label = "Alert digest"
		}

		card.Title = strings.TrimPrefix(card.Title, "Digest: ")
	}

	card.Author.Name = "limpet.sh  •  " + label
	if !at.IsZero() {
		card.Timestamp = at.UTC().Format(time.RFC3339)
	}

	if n.Rule != nil && n.Rule.Name != "" {
		card.Footer = &discordFooter{Text: "Rule · " + render.Truncate(n.Rule.Name, 512)}
	}

	if strings.TrimSpace(card.Title) == "" {
		card.Title = label
	}

	// Byte bounds also keep the combined text under 6,000 characters.
	// Fleet reports use a short description and three bounded list fields.
	card.Title = render.Truncate(card.Title, 256)

	card.Description = render.Truncate(card.Description, 4096)
	if u, err := url.Parse(card.URL); err != nil || u.Host == "" || (u.Scheme != "https" && u.Scheme != "http") || len(card.URL) > 2048 {
		card.URL = ""
	}

	msg := discordPayload{Embeds: []discordEmbed{card}}
	msg.AllowedMentions.Parse = []string{}

	return msg
}

func discordReport(s reports.Snapshot) discordEmbed {
	if s.Fleet != nil {
		return discordFleet(s)
	}

	// Older snapshots have action counts but no severity breakdown.
	card := discordEmbed{Title: s.Schedule.Name, Color: discordBlue}
	switch {
	case s.Headline.PatchNow > 0:
		card.Color = discordRed
	case s.Headline.PatchThisWeek > 0 || s.Headline.StaleAgents > 0:
		card.Color = discordAmber
	}

	card.Description = fmt.Sprintf("**%s**\n%s  ·  Limpets not reporting: %s",
		reports.Summary(s), render.EstateSummary(s.Estate), render.ReportMetric(s, "stale_agents"))
	card.Footer = &discordFooter{Text: render.ReportComparison(s)}

	for _, metric := range []struct{ name, key string }{
		{"Patch now (KEV)", "patch_now"},
		{"This week", "patch_this_week"},
		{"When convenient", "when_convenient"},
		{"Images to update", "images_to_update"},
		{"Reboots required", "reboots_required"},
		{"No fix available", "no_fix_findings"},
		{"Open findings", "total_open_findings"},
		{"Newly opened", "opened_since_last"},
		{"Resolved", "resolved_since_last"},
	} {
		card.Fields = append(card.Fields, discordField{Name: metric.name, Value: render.ReportMetric(s, metric.key), Inline: true})
	}

	return card
}
