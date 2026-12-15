package ingest

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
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

func TestSuspendedAgent(t *testing.T) {
	e, secret := newRotateEnv(t)

	ctx := t.Context()
	if _, err := e.s.Pool.Exec(ctx, `INSERT INTO enrollment_tokens (token,workspace_id,expires_at) VALUES($1,$2,now()+interval '1 hour')`, e.agent, e.workspaceID); err != nil {
		t.Fatal(err)
	}

	if _, err := e.s.Pool.Exec(ctx, `UPDATE workspaces SET suspended_at=now() WHERE id=$1`, e.workspaceID); err != nil {
		t.Fatal(err)
	}

	for _, handler := range []http.HandlerFunc{e.h.Enroll, e.h.Snapshot, e.h.Rotate, e.h.Config, e.h.Status} {
		rec := e.do(handler, secret, enrollRequest{EnrollmentToken: e.agent})
		if rec.Code != 403 || strings.TrimSpace(rec.Body.String()) != "this organization is suspended" {
			t.Fatalf("got %d %s", rec.Code, rec.Body)
		}
	}

	if _, err := e.s.Pool.Exec(ctx, `UPDATE workspaces SET suspended_at=NULL WHERE id=$1`, e.workspaceID); err != nil {
		t.Fatal(err)
	}

	if rec := e.do(e.h.Enroll, "", enrollRequest{EnrollmentToken: e.agent}); rec.Code != 200 {
		t.Fatalf("token consumed: %s", rec.Body)
	}
}

func TestPushInterval(t *testing.T) {
	e, secret := newRotateEnv(t)
	e.h.MinPushInterval = 10 * time.Second
	refs := []string{"local"}

	for _, name := range []string{"one.example", "two.example"} {
		var ref string
		if err := e.s.Pool.QueryRow(t.Context(), `SELECT mgmt_add_remote_host($1,$2,$3,22,'upkeep','')`, e.workspaceID, e.agent, name).Scan(&ref); err != nil {
			t.Fatal(err)
		}

		refs = append(refs, strings.TrimPrefix(ref, "ok:"))
	}

	push := func(ref string) *httptest.ResponseRecorder {
		return e.do(e.h.Snapshot, secret, map[string]any{"schema_version": 1, "host": map[string]string{"ref": ref}})
	}

	responses := make(chan *httptest.ResponseRecorder, len(refs))
	for _, ref := range refs {
		go func() { responses <- push(ref) }()
	}

	for range refs {
		if r := <-responses; r.Code != 202 {
			t.Fatalf("%d %s", r.Code, r.Body)
		}
	}

	for _, ref := range refs {
		if r := push(ref); r.Code != 429 || r.Header().Get("Retry-After") == "" {
			t.Fatalf("expected 429 with Retry-After: %d %s", r.Code, r.Body)
		}
	}

	e.exec("UPDATE agent_hosts SET last_collected_at=now()-interval '11 seconds' WHERE agent_id=$1")

	if r := push("local"); r.Code != 202 {
		t.Fatal(r.Body)
	}

	e.h.MinPushInterval = 0

	if r := push("local"); r.Code != 202 {
		t.Fatal(r.Body)
	}
}
