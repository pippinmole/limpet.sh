package store

import (
	"testing"

	"github.com/pippinmole/limpet.sh/server/internal/notify"
)

func TestLinks(t *testing.T) {
	host := &notify.Host{ID: "h1"}
	vuln := notify.Event{Host: host, Finding: &notify.Finding{VulnKey: "CVE-2026-1"}}
	image := notify.Event{Host: host, Finding: &notify.Finding{VulnKey: "CVE-2026-1", ImageID: "sha256:ab"}}

	alert := notify.Event{Host: host}
	for name, tc := range map[string]struct {
		ev   notify.Event
		want string
	}{
		"host finding":  {vuln, "https://x.test/dashboard/acme/hosts/h1/vulnerabilities?v=CVE-2026-1"},
		"image finding": {image, "https://x.test/dashboard/acme/images/-/sha256:ab?host=h1&q=CVE-2026-1&tab=vulnerabilities"},
		"alert":         {alert, "https://x.test/dashboard/acme/alerts?host=h1"},
		"no host":       {notify.Event{}, ""},
	} {
		if got := eventURL("https://x.test", "acme", tc.ev); got != tc.want {
			t.Errorf("%s: %q, want %q", name, got, tc.want)
		}
		// A trailing slash on the base is tolerated.
		if got := eventURL("https://x.test/", "acme", tc.ev); got != tc.want {
			t.Errorf("%s with trailing slash: %q, want %q", name, got, tc.want)
		}

		if got := eventURL("", "acme", tc.ev); got != "" {
			t.Errorf("%s without a base: %q", name, got)
		}
	}

	if got := ReportURL("https://x.test/", "acme", "r-1"); got != "https://x.test/dashboard/acme/reports/r-1" {
		t.Errorf("report: %q", got)
	}

	if got := ReportURL("", "acme", "r-1"); got != "" {
		t.Errorf("report without a base: %q", got)
	}
}

func TestSetLinks(t *testing.T) {
	d := Delivery{WorkspaceSlug: "acme"}
	d.Notification = notify.Notification{
		Events: []notify.Event{
			// An old payload: stored with the pre-organization address.
			{URL: "https://x.test/dashboard/alerts?host=h1", Host: &notify.Host{ID: "h1"}},
			{URL: "https://x.test/dashboard/alerts?host=h2", Host: &notify.Host{ID: "h2"}},
		},
		Report: &notify.Report{ID: "r-1"},
	}
	d.SetLinks("https://x.test/")

	if got := d.Notification.Events[0].URL; got != "https://x.test/dashboard/acme/alerts?host=h1" {
		t.Errorf("event 0: %q", got)
	}

	if got := d.Notification.Events[1].URL; got != "https://x.test/dashboard/acme/alerts?host=h2" {
		t.Errorf("event 1: %q", got)
	}

	if got := d.Notification.Report.URL; got != "https://x.test/dashboard/acme/reports/r-1" {
		t.Errorf("report: %q", got)
	}

	if got := d.Notification.OrgURL; got != "https://x.test/dashboard/acme" {
		t.Errorf("org link: %q", got)
	}

	// No base now: stored links are cleared, nothing is built.
	d.SetLinks("")

	if d.Notification.Events[0].URL != "" || d.Notification.Events[1].URL != "" ||
		d.Notification.Report.URL != "" || d.Notification.OrgURL != "" {
		t.Errorf("links without a base: %+v", d.Notification)
	}
}
