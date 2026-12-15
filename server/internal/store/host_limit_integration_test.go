package store

import (
	"errors"
	"testing"
)

func (f *agentFixture) setLimit(limit any) {
	f.t.Helper()

	if _, err := f.s.Pool.Exec(f.t.Context(), `UPDATE workspaces SET host_limit=$1 WHERE id=$2`, limit, f.workspaceID); err != nil {
		f.t.Fatal(err)
	}
}

const archiveSQL = `SELECT mgmt_set_host_archived($1,$2,$3)`

func TestHostLimit(t *testing.T) {
	f := newAgentFixture(t)
	f.setLimit(5)

	agents := make([]string, 6)
	for i := range agents {
		agents[i] = f.enroll("")
	}

	identity := f.machineID()

	host := f.push(agents[0], HostClaim{MachineID: identity}).HostID
	for _, a := range agents[1:5] {
		f.push(a, HostClaim{})
	}

	claim := HostClaim{Hostname: "sixth"}
	_, err := f.tryPush(agents[5], claim)

	var limit HostLimitError
	if !errors.As(err, &limit) || limit.Limit != 5 || f.hostsOfWorkspace() != 5 {
		t.Fatalf("sixth server: %v", err)
	}

	if f.count(`SELECT count(*) FROM agent_refusals WHERE agent_id=$1 AND hostname='sixth' AND reason='host_limit'`, agents[5]) != 1 {
		t.Fatal("missing refusal after rollback")
	}

	if got := f.mgmt(`SELECT mgmt_add_remote_host($1,$2,'example.org',22,'upkeep','')`, f.workspaceID, agents[0]); got != "host_limit" {
		t.Fatal(got)
	}

	if got := f.mgmt(archiveSQL, f.workspaceID, host, true); got != "ok" {
		t.Fatal(got)
	}

	f.push(agents[5], claim)

	if got := f.mgmt(archiveSQL, f.workspaceID, host, false); got != "host_limit" {
		t.Fatal(got)
	}

	if _, err := f.s.Pool.Exec(t.Context(), `UPDATE agents SET revoked_at=now() WHERE id=$1`, agents[0]); err != nil {
		t.Fatal(err)
	}

	if _, err := f.tryPush(f.enroll(""), HostClaim{MachineID: identity}); !errors.As(err, &limit) {
		t.Fatalf("reattachment: %v", err)
	}

	f.setLimit(2)

	for _, a := range agents[1:] {
		f.push(a, HostClaim{})
	}
}

func TestHostLimitConcurrent(t *testing.T) {
	f := newAgentFixture(t)
	f.setLimit(5)

	start := make(chan struct{})
	results := make(chan error, 10)

	for range 10 {
		a := f.enroll("")

		go func() { <-start; _, err := f.tryPush(a, HostClaim{}); results <- err }()
	}

	close(start)

	accepted := 0

	for range 10 {
		var limit HostLimitError
		if err := <-results; err == nil {
			accepted++
		} else if !errors.As(err, &limit) {
			t.Error(err)
		}
	}

	if accepted != 5 || f.hostsOfWorkspace() != 5 {
		t.Fatalf("accepted %d, hosts %d", accepted, f.hostsOfWorkspace())
	}
}

func TestHostLimitArchived(t *testing.T) {
	f := newAgentFixture(t)
	agent := f.enroll("")
	local := f.push(agent, HostClaim{}).HostID

	remote := f.addRemote(agent, "remote.example")
	for _, host := range []string{local, remote} {
		ref := host
		if host == local {
			ref = LocalRef
		}

		f.setLimit(5)

		if got := f.mgmt(archiveSQL, f.workspaceID, host, true); got != "ok" {
			t.Fatal(got)
		}

		if _, err := f.tryPush(agent, HostClaim{Ref: ref}); !errors.Is(err, ErrHostArchived) {
			t.Fatalf("archived %s: %v", ref, err)
		}

		f.setLimit(nil)
		f.push(agent, HostClaim{Ref: ref})
	}
}

func TestHostLimitConcurrentUnarchive(t *testing.T) {
	f := newAgentFixture(t)
	f.setLimit(5)
	agent := f.enroll("")

	host := f.push(agent, HostClaim{}).HostID
	for range 50 {
		if got := f.mgmt(archiveSQL, f.workspaceID, host, true); got != "ok" {
			t.Fatal(got)
		}

		done := make(chan error, 1)

		go func() { _, err := f.tryPush(agent, HostClaim{}); done <- err }()

		if got := f.mgmt(archiveSQL, f.workspaceID, host, false); got != "ok" {
			t.Fatal(got)
		}

		if err := <-done; err != nil && !errors.Is(err, ErrHostArchived) {
			t.Fatal(err)
		}
	}
}
