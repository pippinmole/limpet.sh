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

			var got struct {
				Content  string
				Mentions struct{ Parse []string } `json:"allowed_mentions"`
			}
			if err := json.NewDecoder(r.Body).Decode(&got); err != nil {
				t.Fatal(err)
			}

			if !strings.Contains(got.Content, "Test notification") || got.Mentions.Parse == nil || len(got.Mentions.Parse) != 0 {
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
		Kind:   notify.KindReport,
		Report: &notify.Report{URL: link, Snapshot: &reports.Snapshot{Headline: reports.Headline{PatchNow: 3}}},
		Rule:   &notify.RuleRef{Name: "@everyone" + strings.Repeat("🐚", 1000)},
	}

	got := discordMessage(n).Content
	if !strings.Contains(got, "Patch now (KEV): 3") || !strings.HasSuffix(got, "<"+link+">") || len(got) > 2000 || !utf8.ValidString(got) {
		t.Errorf("invalid report: %s", got)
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
