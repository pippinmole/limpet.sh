package terminal

import (
	"fmt"
	"strings"
	"time"
)

func plural(n int, unit string) string {
	if n != 1 {
		unit += "s"
	}

	return fmt.Sprintf("%d %s", n, unit)
}

// Duration spells out a whole number of seconds, such as "1 hour 30 minutes".
// Plain output keeps the short form that `config set interval` accepts.
func (r *Renderer) Duration(d time.Duration) string {
	if r.Plain {
		s := d.String()
		if strings.HasSuffix(s, "m0s") {
			s = strings.TrimSuffix(s, "0s")
		}

		if strings.HasSuffix(s, "h0m") {
			s = strings.TrimSuffix(s, "0m")
		}

		return s
	}

	var parts []string

	for _, unit := range []struct {
		size time.Duration
		name string
	}{{time.Hour, "hour"}, {time.Minute, "minute"}, {time.Second, "second"}} {
		if n := int(d / unit.size); n > 0 {
			parts = append(parts, plural(n, unit.name))
			d %= unit.size
		}
	}

	return strings.Join(parts, " ")
}

// Time makes a row from an RFC 3339 timestamp: how long ago it was, with the
// UTC time beside it. Plain output and unexpected values keep the timestamp.
func (r *Renderer) Time(label, timestamp string, now time.Time) Row {
	at, err := time.Parse(time.RFC3339, timestamp)
	if err != nil || r.Plain {
		return Row{Label: label, Value: timestamp}
	}

	return Row{Label: label, Value: ago(now.Sub(at)), Note: at.UTC().Format("2006-01-02 15:04 UTC")}
}

func ago(d time.Duration) string {
	switch {
	case d < 5*time.Second: // also a clock that was set back
		return "just now"
	case d < time.Minute:
		return plural(int(d/time.Second), "second") + " ago"
	case d < time.Hour:
		return plural(int(d/time.Minute), "minute") + " ago"
	case d < 48*time.Hour:
		return plural(int(d/time.Hour), "hour") + " ago"
	default:
		return plural(int(d/(24*time.Hour)), "day") + " ago"
	}
}
