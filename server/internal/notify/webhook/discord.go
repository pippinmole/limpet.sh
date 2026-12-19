// Discord incoming webhooks use the same guarded POST and retry handling
// as generic webhooks, with a different schema and payload.
package webhook

import (
	"net/url"
	"regexp"
	"strings"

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
	Content         string `json:"content"`
	AllowedMentions struct {
		Parse []string `json:"parse"`
	} `json:"allowed_mentions"`
}

func discordMessage(n notify.Notification) discordPayload {
	var body, link string

	title := n.Summary

	switch {
	case n.Kind == notify.KindTest:
		title = "Test notification from limpet.sh"
		body = "Your Discord channel works. Alerts and scheduled reports will arrive here."
	case n.Kind == notify.KindReport:
		body = "The report is no longer available."

		if n.Report != nil && n.Report.Snapshot != nil {
			s := *n.Report.Snapshot
			title, body, link = reports.Title(s), render.ReportHeadline(s), n.Report.URL
		}
	case len(n.Events) == 1:
		e := n.Events[0]
		title, body, link = render.Title(e), render.Body(e), e.URL
	default:
		body = render.List(n.Events, 10)
		link = render.CommonURL(n.Events, n.OrgURL)
	}

	if title == "" {
		title = "limpet.sh notification"
	}

	if n.Kind == notify.KindDigest && !strings.HasPrefix(title, "Digest: ") {
		title = "Digest: " + title
	}

	if n.Rule != nil && n.Rule.Name != "" {
		body += "\nRule: " + n.Rule.Name
	}

	// A byte budget conservatively fits Discord's 2,000 character limit
	// even with emoji. Reserve space for the full dashboard link.
	suffix := ""
	if link != "" && len(link) <= 1500 {
		suffix = "\n<" + link + ">"
	}

	content := "**" + render.Truncate(title, 300) + "**\n" + body
	msg := discordPayload{Content: render.Truncate(content, 2000-len(suffix)) + suffix}
	msg.AllowedMentions.Parse = []string{}

	return msg
}
