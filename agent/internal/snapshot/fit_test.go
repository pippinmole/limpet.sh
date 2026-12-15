package snapshot

import (
	"bytes"
	"encoding/json"
	"slices"
	"strings"
	"testing"

	"github.com/pippinmole/upkeep.sh/agent/internal/collector"
)

func TestFit(t *testing.T) {
	s := collector.Snapshot{
		Packages:   []collector.Package{{Name: strings.Repeat("p", 1024)}},
		Collectors: map[string]collector.CollectorStatus{},
		Docker: &collector.Docker{
			Networks:      []collector.DockerNetwork{{Name: strings.Repeat("n", 1024)}},
			SwarmServices: []collector.SwarmService{{}}, Images: []collector.DockerImage{{}}, Containers: []collector.DockerContainer{{}},
		},
		Services: []collector.Service{{}}, Users: []collector.User{{}}, ListeningSockets: []collector.Socket{{Proto: "tcp"}, {Proto: "udp"}},
	}

	order := []string{"docker_networks", "swarm_services", "docker_images", "docker_containers", "systemd_services", "local_users", "tcp_listeners", "udp_listeners"}
	for _, k := range order {
		s.Collectors[k] = collector.OK()
	}

	orig, err := json.Marshal(s)
	if err != nil {
		t.Fatal(err)
	}

	body, dropped, err := Fit(&s, len(orig))
	if err != nil || !bytes.Equal(orig, body) || len(dropped) > 0 {
		t.Fatalf("small snapshot changed: %v %v", dropped, err)
	}

	body, dropped, err = Fit(&s, len(orig)-1)
	if err != nil || len(body) >= len(orig) || !slices.Equal(dropped, order[:1]) {
		t.Fatalf("first drop: %v %v", dropped, err)
	}

	body, dropped, err = Fit(&s, 1)
	if err != nil || !slices.Equal(dropped, order[1:]) {
		t.Fatalf("remaining drops: %v %v", dropped, err)
	}

	var got collector.Snapshot
	if err := json.Unmarshal(body, &got); err != nil {
		t.Fatal(err)
	}

	if !slices.Equal(got.Packages, s.Packages) || len(got.Packages) != 1 || len(got.Services)+len(got.Users)+len(got.ListeningSockets) > 0 {
		t.Fatal("wrong sections retained")
	}

	if d := got.Docker; d != nil && len(d.Networks)+len(d.SwarmServices)+len(d.Images)+len(d.Containers) > 0 {
		t.Fatal("Docker inventory retained")
	}

	for _, k := range order {
		if st := got.Collectors[k]; st.Status != "error" || st.Error != "left out: snapshot too large" {
			t.Errorf("%s: %+v", k, st)
		}
	}
}
