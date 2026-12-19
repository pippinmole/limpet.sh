package webhook

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/pippinmole/limpet.sh/server/internal/netguard"
	"github.com/pippinmole/limpet.sh/server/internal/notify"
	"github.com/pippinmole/limpet.sh/server/internal/reports"
)

const discordURL = "https://discord.com/api/webhooks/123/fake-token"

type discordTransport func(*http.Request) (*http.Response, error)

func (f discordTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	return f(r)
}

func TestDiscordSend(t *testing.T) {
	g := &netguard.Guard{}
	for _, w := range []*Notifier{NewDiscord(g), New(g)} {
		cfg := notify.Config{"url": discordURL}
		if !w.discord {
			cfg["secret"] = "generated"
		}

		w.client.Transport = discordTransport(func(r *http.Request) (*http.Response, error) {
			if r.Method != http.MethodPost || r.URL.String() != discordURL || r.Header.Get(HeaderSignature) != "" {
				t.Fatal("unexpected Discord request")
			}

			var got discordPayload
			if err := json.NewDecoder(r.Body).Decode(&got); err != nil {
				t.Fatal(err)
			}

			if len(got.Embeds) != 1 || got.Embeds[0].Title != "Discord connected" ||
				got.AllowedMentions.Parse == nil || len(got.AllowedMentions.Parse) != 0 {
				t.Fatalf("unexpected payload: %+v", got)
			}

			return &http.Response{StatusCode: http.StatusNoContent, Body: http.NoBody}, nil
		})

		res, err := w.Send(context.Background(), cfg, notify.Notification{Kind: notify.KindTest})
		if err != nil || res.StatusCode != http.StatusNoContent {
			t.Fatalf("%s: %+v, %v", w.Spec().Type, res, err)
		}
	}
}

func TestDiscordReport(t *testing.T) {
	const link = "https://example.org/reports/1"

	n := notify.Notification{
		Kind: notify.KindReport,
		Report: &notify.Report{URL: link, Snapshot: &reports.Snapshot{
			Headline: reports.Headline{PatchNow: 3},
			Changes:  &reports.Changes{Metrics: map[string]reports.MetricChange{"patch_now": {Delta: 2}}},
		}},
	}

	got := discordMessage(n).Embeds[0]
	if got.URL != link || got.Color != discordRed || len(got.Fields) != 9 ||
		got.Fields[0] != (discordField{Name: "Patch now (KEV)", Value: "3 (+2)", Inline: true}) {
		t.Errorf("invalid report: %+v", got)
	}
}

func TestDiscordAlert(t *testing.T) {
	long := strings.Repeat("🐚", 2000)
	e := notify.Event{
		Type: notify.EventAlertFiring, URL: "https://example.org/alerts",
		Alert: &notify.Alert{Title: long}, Finding: &notify.Finding{KEV: true, SourcePackage: long},
	}
	n := notify.Notification{Kind: notify.KindAlert, Events: []notify.Event{e}, Rule: &notify.RuleRef{Name: "@everyone" + long}}

	got := discordMessage(n).Embeds[0]
	if got.Color != discordRed || got.URL != e.URL || len(got.Title) > 256 || len(got.Description) > 4096 ||
		len(got.Footer.Text) > 530 || !utf8.ValidString(got.Title+got.Description+got.Footer.Text) {
		t.Error("invalid critical alert or truncation")
	}

	n.Events[0].Type = notify.EventAlertResolved
	n.Events[0].Alert.Title = "Outdated package"

	got = discordMessage(n).Embeds[0]
	if got.Color != discordGreen || !strings.Contains(got.Author.Name, "Resolved") {
		t.Error("resolution should take precedence over KEV")
	}
}

func TestDiscordDigest(t *testing.T) {
	n := notify.Notification{
		Kind: notify.KindDigest, Summary: "Digest: Fleet", OrgURL: "https://example.org",
		Events: make([]notify.Event, 12),
	}
	n.Events[0].URL = n.OrgURL + "/a"
	n.Events[1].URL = n.OrgURL + "/b"

	got := discordMessage(n).Embeds[0]
	if got.Title != "Fleet" || got.URL != n.OrgURL || !strings.Contains(got.Description, "…and 2 more") {
		t.Errorf("unexpected digest: %+v", got)
	}
}

func TestDiscordDestination(t *testing.T) {
	w := NewDiscord(&netguard.Guard{})
	for _, raw := range []string{"https://discord.com", discordURL + "/slack", strings.Replace(discordURL, "discord.com", "discord.com.example.org", 1), "http://discord.com/api/webhooks/1/token"} {
		if err := w.Validate(notify.Config{"url": raw}); err == nil {
			t.Errorf("accepted %s", raw)
		}
	}

	w.client.Transport = discordTransport(func(*http.Request) (*http.Response, error) {
		return nil, errors.New("timeout")
	})

	_, err := w.Send(context.Background(), notify.Config{"url": discordURL}, notify.Notification{Kind: notify.KindTest})
	if err == nil || notify.IsPermanent(err) || strings.Contains(err.Error(), "fake-token") {
		t.Fatalf("expected redacted retryable error, got %v", err)
	}
}
