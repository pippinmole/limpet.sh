package render

import (
	"testing"

	"github.com/pippinmole/upkeep.sh/server/internal/notify"
)

func TestCommonURL(t *testing.T) {
	const org = "https://x.test/acme"

	a := notify.Event{URL: org + "/alerts?host=h1"}
	b := notify.Event{URL: org + "/alerts?host=h2"}

	none := notify.Event{}
	for name, tc := range map[string]struct {
		events []notify.Event
		want   string
	}{
		"one event":                   {[]notify.Event{a}, a.URL},
		"same link twice":             {[]notify.Event{a, a}, a.URL},
		"different links":             {[]notify.Event{a, b}, org},
		"a linkless event is ignored": {[]notify.Event{none, a}, a.URL},
		"different links with a gap":  {[]notify.Event{a, none, b}, org},
		"no links":                    {[]notify.Event{none, none}, ""},
		"no events":                   {nil, ""},
	} {
		if got := CommonURL(tc.events, org); got != tc.want {
			t.Errorf("%s: %q, want %q", name, got, tc.want)
		}
	}
	// No organization link (no dashboard base): differing links give none.
	if got := CommonURL([]notify.Event{a, b}, ""); got != "" {
		t.Errorf("empty org link: %q", got)
	}
}
