package ingest

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestUploadLimits(t *testing.T) {
	e, secret := newRotateEnv(t)
	ref := "local"
	request := func(enroll bool, size int, unknownLength bool, want int) {
		t.Helper()

		body := `{"schema_version":1,"host":{"ref":"local","hostname":"demo"}}`
		handler := e.h.Snapshot

		if enroll {
			body = `{"enrollment_token":"missing"}`
			handler = e.h.Enroll
		}

		req := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(body+strings.Repeat(" ", size-len(body))))
		if unknownLength {
			req.ContentLength = -1
		}

		req.Header.Set("X-Agent-ID", e.agent)
		req.Header.Set("Authorization", "Bearer "+secret)
		req.Header.Set("X-Upkeep-Host-Ref", ref)

		rec := httptest.NewRecorder()
		handler(rec, req)

		if rec.Code != want {
			t.Errorf("enroll=%t bytes=%d unknownLength=%t: got %d (%s), want %d", enroll, size, unknownLength, rec.Code, rec.Body, want)
		}
	}
	request(true, 64<<10, false, http.StatusUnauthorized)
	request(true, 64<<10+1, false, http.StatusRequestEntityTooLarge)
	request(true, 64<<10+1, true, http.StatusRequestEntityTooLarge)
	request(false, 16<<20, false, http.StatusAccepted)
	request(false, 16<<20+1, false, http.StatusRequestEntityTooLarge)
	request(false, 16<<20+1, true, http.StatusRequestEntityTooLarge)

	check := func(wantSnapshots, wantRefusals int) {
		t.Helper()

		var snapshots, refusals int

		err := e.s.Pool.QueryRow(t.Context(), `SELECT
			(SELECT count(*) FROM snapshots WHERE agent_id=$1),
			(SELECT count(*) FROM agent_refusals WHERE agent_id=$1 AND target_ref='local' AND reason='too_large')`, e.agent).Scan(&snapshots, &refusals)
		if err != nil || snapshots != wantSnapshots || refusals != wantRefusals {
			t.Fatalf("snapshots=%d refusals=%d: %v", snapshots, refusals, err)
		}
	}
	check(1, 1)

	if rec := e.push(secret); rec.Code != http.StatusAccepted {
		t.Fatal(rec.Body)
	}

	check(2, 0)

	var target string
	if err := e.s.Pool.QueryRow(t.Context(), `SELECT mgmt_add_remote_host($1,$2,'demo.example',22,'upkeep','')`, e.workspaceID, e.agent).Scan(&target); err != nil {
		t.Fatal(err)
	}

	ref = strings.TrimPrefix(target, "ok:")

	request(false, 16<<20+1, true, http.StatusRequestEntityTooLarge)

	ref = "unassigned"

	request(false, 16<<20+1, false, http.StatusRequestEntityTooLarge)

	var recorded string
	if err := e.s.Pool.QueryRow(t.Context(), `SELECT string_agg(target_ref,',') FROM agent_refusals WHERE agent_id=$1`, e.agent).Scan(&recorded); err != nil || "ok:"+recorded != target {
		t.Fatalf("recorded %q, expected only %s: %v", recorded, target, err)
	}
}

func TestHostLimitHTTP(t *testing.T) {
	e, secret := newRotateEnv(t)
	if _, err := e.s.Pool.Exec(t.Context(), `UPDATE workspaces SET host_limit=0 WHERE id=$1`, e.workspaceID); err != nil {
		t.Fatal(err)
	}

	if rec := e.push(secret); rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), "can have 0 servers") {
		t.Fatalf("%d: %s", rec.Code, rec.Body)
	}

	if _, err := e.s.Pool.Exec(t.Context(), `UPDATE workspaces SET host_limit=1 WHERE id=$1`, e.workspaceID); err != nil {
		t.Fatal(err)
	}

	if rec := e.push(secret); rec.Code != http.StatusAccepted {
		t.Fatal(rec.Body)
	}

	e.exec(`UPDATE hosts SET archived_at=now() WHERE id IN (SELECT host_id FROM agent_hosts WHERE agent_id=$1)`)

	if rec := e.push(secret); rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), "this server is archived") {
		t.Fatalf("%d: %s", rec.Code, rec.Body)
	}
}
