package snapshot

import (
	"encoding/json"

	"github.com/pippinmole/limpet.sh/agent/internal/collector"
)

// MaxBytes is a soft budget. The API leaves another 8 MiB for packages.
const MaxBytes = 8 << 20

// Fit encodes s, removing optional sections in priority order only when
// needed. A failed collector preserves the server's last known inventory.
func Fit(s *collector.Snapshot, budget int) (body []byte, dropped []string, err error) {
	body, err = json.Marshal(s)
	if err != nil || len(body) <= budget {
		return body, nil, err
	}

	drop := func(names ...string) bool {
		if s.Collectors == nil {
			s.Collectors = make(map[string]collector.CollectorStatus)
		}

		for _, name := range names {
			s.Collectors[name] = collector.CollectorStatus{Status: collector.StatusError, Error: "left out: snapshot too large"}
			dropped = append(dropped, name)
		}

		body, err = json.Marshal(s)

		return err != nil || len(body) <= budget
	}

	if d := s.Docker; d != nil {
		if len(d.Networks) > 0 {
			d.Networks = nil

			if drop(collector.CollectorDockerNetworks) {
				return body, dropped, err
			}
		}

		if len(d.SwarmServices) > 0 {
			d.SwarmServices = nil

			if drop(collector.CollectorSwarmServices) {
				return body, dropped, err
			}
		}

		if len(d.Images) > 0 {
			d.Images = nil

			if drop(collector.CollectorDockerImages) {
				return body, dropped, err
			}
		}

		if len(d.Containers) > 0 {
			d.Containers = nil

			if drop(collector.CollectorDockerContainers) {
				return body, dropped, err
			}
		}
	}

	if len(s.Services) > 0 {
		s.Services = nil

		if drop(collector.CollectorSystemdServices) {
			return body, dropped, err
		}
	}

	if len(s.Users) > 0 {
		s.Users = nil

		if drop(collector.CollectorLocalUsers) {
			return body, dropped, err
		}
	}

	if len(s.ListeningSockets) > 0 {
		s.ListeningSockets = nil

		drop(collector.CollectorTCPListeners, collector.CollectorUDPListeners)
	}

	return body, dropped, err
}
